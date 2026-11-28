/**
 * Snapshot archive I/O.
 *
 * Uses `mongodump` / `mongorestore` CLIs when installed on PATH, and falls back
 * transparently to the `mongodb` Node driver (lossless EJSON + index definitions,
 * plus a built-in reader for `mongodump --archive` and `mongodump --out` trees).
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { BSON, MongoClient } from 'mongodb';
import { resolveSafeTestUri } from '../guard.mjs';
import { DRIVER_ARCHIVE_FORMAT, MONGODUMP_ARCHIVE_MAGIC } from './constants.mjs';
import { dbNameOf, serverUri } from './uri.mjs';

const { EJSON } = BSON;

const INDEX_OPTION_KEYS = [
  'name',
  'unique',
  'sparse',
  'partialFilterExpression',
  'expireAfterSeconds',
  'collation',
  'wildcardProjection',
  'hidden',
  'bits',
  'min',
  'max',
  '2dsphereIndexVersion',
  'weights',
  'default_language',
  'language_override',
];

function commandExists(bin) {
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

let cachedDumpAvailable = null;
let cachedRestoreAvailable = null;

export function hasMongoDump() {
  cachedDumpAvailable ??= commandExists('mongodump');
  return cachedDumpAvailable;
}

export function hasMongoRestore() {
  cachedRestoreAvailable ??= commandExists('mongorestore');
  return cachedRestoreAvailable;
}

function isGzipBuffer(buf) {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function maybeGunzip(buf) {
  return isGzipBuffer(buf) ? gunzipSync(buf) : buf;
}

function deserialiseBsonStream(buf) {
  const docs = [];
  let pos = 0;
  while (pos < buf.length) {
    if (pos + 4 > buf.length) {
      throw new Error(`Truncated BSON stream at byte ${pos}`);
    }
    const size = buf.readInt32LE(pos);
    if (size < 5 || pos + size > buf.length) {
      throw new Error(`Invalid BSON document size ${size} at byte ${pos}`);
    }
    docs.push(BSON.deserialize(buf.subarray(pos, pos + size)));
    pos += size;
  }
  return docs;
}

/**
 * Parse a `mongodump --archive` buffer (already decompressed).
 * Layout: 4-byte magic (6de29981), prelude BSON docs + int32(-1) terminator,
 * then slices of [NamespaceHeader BSON doc, ...collection BSON docs, int32(-1)].
 */
export function parseMongodumpArchiveBuffer(raw) {
  if (raw.length < 8 || !raw.subarray(0, 4).equals(MONGODUMP_ARCHIVE_MAGIC)) {
    throw new Error('Not a mongodump archive buffer');
  }
  const collections = new Map();
  let dbName = null;
  let pos = 4;
  let state = 'prelude';
  let currentColl = null;

  const ensureEntry = (collName) => {
    if (!collections.has(collName)) {
      collections.set(collName, { options: {}, indexes: [], documents: [] });
    }
    return collections.get(collName);
  };

  while (pos < raw.length) {
    if (pos + 4 > raw.length) {
      throw new Error(`Truncated mongodump archive at byte ${pos}`);
    }
    const size = raw.readInt32LE(pos);
    if (size === -1) {
      pos += 4;
      state = 'slice_header';
      currentColl = null;
      continue;
    }
    if (size < 5 || pos + size > raw.length) {
      throw new Error(`Invalid BSON size ${size} in mongodump archive at byte ${pos}`);
    }
    const doc = BSON.deserialize(raw.subarray(pos, pos + size));
    pos += size;

    if (state === 'prelude') {
      if (doc.db && doc.collection) {
        if (doc.collection.startsWith('system.')) continue;
        dbName ??= doc.db;
        const entry = ensureEntry(doc.collection);
        if (typeof doc.metadata === 'string' && doc.metadata) {
          const meta = EJSON.parse(doc.metadata);
          entry.options = meta.options ?? {};
          entry.indexes = Array.isArray(meta.indexes) ? meta.indexes : [];
        }
      }
    } else if (state === 'slice_header') {
      dbName ??= doc.db ?? null;
      currentColl = doc.collection ?? null;
      if (currentColl && !currentColl.startsWith('system.')) ensureEntry(currentColl);
      state = 'slice_docs';
    } else if (state === 'slice_docs') {
      if (currentColl && !currentColl.startsWith('system.')) {
        ensureEntry(currentColl).documents.push(doc);
      }
    }
  }

  return {
    kind: 'mongodump-archive',
    dbName: dbName || 'snapshot',
    collections: Object.fromEntries(collections),
  };
}

function readMongodumpDirectory(dirPath) {
  const entries = readdirSync(dirPath, { withFileTypes: true });
  // Either `<dir>/<dbName>/*.bson[.gz]` or directly `<dir>/*.bson[.gz]`.
  let dbDir = dirPath;
  let dbName = path.basename(dirPath);
  const subdirs = entries.filter((e) => e.isDirectory());
  const hasBsonHere = entries.some((e) => e.isFile() && /\.bson(\.gz)?$/.test(e.name));
  if (!hasBsonHere && subdirs.length === 1) {
    dbName = subdirs[0].name;
    dbDir = path.join(dirPath, dbName);
  }

  const files = readdirSync(dbDir);
  const collections = {};

  for (const file of files) {
    const bsonMatch = /^(.+)\.bson(\.gz)?$/.exec(file);
    if (!bsonMatch) continue;
    const collName = bsonMatch[1];
    if (collName.startsWith('system.')) continue;
    const raw = maybeGunzip(readFileSync(path.join(dbDir, file)));
    collections[collName] ??= { options: {}, indexes: [], documents: [] };
    collections[collName].documents = deserialiseBsonStream(raw);
  }

  for (const file of files) {
    const metaMatch = /^(.+)\.metadata\.json(\.gz)?$/.exec(file);
    if (!metaMatch) continue;
    const collName = metaMatch[1];
    if (collName.startsWith('system.')) continue;
    const raw = maybeGunzip(readFileSync(path.join(dbDir, file))).toString('utf8');
    const meta = EJSON.parse(raw);
    collections[collName] ??= { options: {}, indexes: [], documents: [] };
    collections[collName].options = meta.options ?? {};
    collections[collName].indexes = Array.isArray(meta.indexes) ? meta.indexes : [];
  }

  return { kind: 'mongodump-dir', dbName, collections };
}

/**
 * Read any supported archive (`mongodump --archive[.gz]`, `mongodump --out` dir,
 * or portable driver EJSON archive `[.gz]`) into memory.
 *
 * @param {string} archivePath
 * @returns {{ kind: string, dbName: string, collections: Record<string, { options: object, indexes: object[], documents: object[] }> }}
 */
export function readArchiveCollections(archivePath) {
  if (!existsSync(archivePath)) {
    throw new Error(`Archive not found: ${archivePath}`);
  }
  const st = statSync(archivePath);
  if (st.isDirectory()) {
    return readMongodumpDirectory(archivePath);
  }
  const rawFile = readFileSync(archivePath);
  const unpacked = maybeGunzip(rawFile);
  if (unpacked.length >= 4 && unpacked.subarray(0, 4).equals(MONGODUMP_ARCHIVE_MAGIC)) {
    return parseMongodumpArchiveBuffer(unpacked);
  }
  const parsed = EJSON.parse(unpacked.toString('utf8'));
  if (!parsed || parsed.format !== DRIVER_ARCHIVE_FORMAT || typeof parsed.collections !== 'object') {
    throw new Error(`Unsupported archive format in ${archivePath}`);
  }
  return {
    kind: 'driver-ejson',
    dbName: parsed.dbName || 'snapshot',
    collections: parsed.collections,
  };
}

/**
 * Read all non-system collections, documents and index specs from a live test DB.
 * @param {string} uri
 * @param {{ env?: Record<string, string|undefined> }} [options]
 */
export async function readDatabaseCollections(uri, { env = process.env } = {}) {
  uri = await resolveSafeTestUri(uri, env);
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db(dbNameOf(uri));
    const infos = await db.listCollections({}, { nameOnly: false }).toArray();
    const collections = {};
    for (const info of infos) {
      if (!info.name || info.name.startsWith('system.') || info.type === 'view') continue;
      const coll = db.collection(info.name);
      const [documents, indexes] = await Promise.all([
        coll.find({}).toArray(),
        coll.listIndexes().toArray(),
      ]);
      collections[info.name] = {
        options: info.options ?? {},
        indexes,
        documents,
      };
    }
    return { dbName: db.databaseName, collections };
  } finally {
    await client.close();
  }
}

/**
 * Write an in-memory collection map into a portable gzipped EJSON archive.
 */
export function writeDriverArchive(outArchive, { dbName = 'snapshot', collections }) {
  mkdirSync(path.dirname(path.resolve(outArchive)), { recursive: true });
  const tmpPath = `${outArchive}.tmp-${process.pid}-${Date.now()}`;
  const payload = {
    format: DRIVER_ARCHIVE_FORMAT,
    dbName,
    createdAt: new Date().toISOString(),
    collections,
  };
  const encoded = EJSON.stringify(payload, { relaxed: false });
  const outBuf = outArchive.endsWith('.json') ? Buffer.from(encoded, 'utf8') : gzipSync(Buffer.from(encoded, 'utf8'));
  writeFileSync(tmpPath, outBuf);
  renameSync(tmpPath, outArchive);
}

/**
 * Apply an in-memory collection map (`{ options, indexes, documents }`) to a fresh
 * local test database via the MongoDB Node driver.
 */
export async function writeCollectionsToDatabase(targetUri, collections, { env = process.env } = {}) {
  targetUri = await resolveSafeTestUri(targetUri, env);
  const client = new MongoClient(targetUri);
  await client.connect();
  try {
    const db = client.db(dbNameOf(targetUri));
    await db.dropDatabase();

    for (const [collName, spec] of Object.entries(collections)) {
      if (collName.startsWith('system.')) continue;
      const createOpts = spec?.options && Object.keys(spec.options).length > 0 ? spec.options : undefined;
      const coll = await db.createCollection(collName, createOpts);

      const docs = spec?.documents ?? [];
      if (docs.length > 0) {
        await coll.insertMany(docs, { ordered: false });
      }

      for (const idx of spec?.indexes ?? []) {
        if (!idx?.key || idx.name === '_id_') continue;
        const opts = {};
        for (const k of INDEX_OPTION_KEYS) {
          if (idx[k] !== undefined) opts[k] = idx[k];
        }
        await coll.createIndex(idx.key, opts);
      }
    }
  } finally {
    await client.close();
  }
}

/**
 * Dump a local test database to `outArchive`. Uses `mongodump` CLI if present
 * (unless `backend === 'driver'`), else falls back to the driver EJSON archive.
 *
 * @param {string} sourceUri
 * @param {string} outArchive
 * @param {{ backend?: 'auto'|'cli'|'driver', env?: Record<string, string|undefined> }} [options]
 */
export async function dumpDatabase(sourceUri, outArchive, { backend = 'auto', env = process.env } = {}) {
  sourceUri = await resolveSafeTestUri(sourceUri, env);
  const useCli = backend === 'cli' || (backend === 'auto' && hasMongoDump() && !outArchive.endsWith('.json'));

  mkdirSync(path.dirname(path.resolve(outArchive)), { recursive: true });
  if (useCli) {
    const tmpPath = `${outArchive}.tmp-${process.pid}-${Date.now()}`;
    try {
      const args = [`--uri=${sourceUri}`, `--archive=${tmpPath}`, '--gzip'];
      execFileSync('mongodump', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      renameSync(tmpPath, outArchive);
      return { backend: 'cli', archive: outArchive };
    } catch (err) {
      rmSync(tmpPath, { force: true });
      throw err;
    }
  }

  const snapshot = await readDatabaseCollections(sourceUri, { env });
  writeDriverArchive(outArchive, snapshot);
  return { backend: 'driver', archive: outArchive };
}

/**
 * Restore an archive into a fresh local test database. Drops `targetUri` first
 * so no leftover collections from earlier runs remain. Uses `mongorestore` CLI
 * for mongodump archives/directories when installed (unless `backend === 'driver'`),
 * and the MongoDB driver otherwise.
 *
 * @param {string} archivePath
 * @param {string} targetUri
 * @param {{ backend?: 'auto'|'cli'|'driver', env?: Record<string, string|undefined> }} [options]
 */
export async function restoreDatabase(archivePath, targetUri, { backend = 'auto', env = process.env } = {}) {
  targetUri = await resolveSafeTestUri(targetUri, env);
  if (!existsSync(archivePath)) {
    throw new Error(`Archive not found: ${archivePath}`);
  }

  const parsed = readArchiveCollections(archivePath);
  const targetDb = dbNameOf(targetUri);
  const canUseCli =
    (parsed.kind === 'mongodump-archive' || parsed.kind === 'mongodump-dir') &&
    (backend === 'cli' || (backend === 'auto' && hasMongoRestore()));

  if (canUseCli) {
    // Drop the whole target database first; mongorestore --drop only drops
    // collections present in the archive.
    const client = new MongoClient(targetUri);
    await client.connect();
    try {
      await client.db(targetDb).dropDatabase();
    } finally {
      await client.close();
    }

    const args = [`--uri=${serverUri(targetUri)}`, '--drop'];
    if (parsed.dbName && parsed.dbName !== targetDb) {
      args.push(`--nsFrom=${parsed.dbName}.*`, `--nsTo=${targetDb}.*`);
    }
    if (parsed.kind === 'mongodump-archive') {
      const rawBuf = readFileSync(archivePath);
      if (isGzipBuffer(rawBuf)) args.push('--gzip');
      args.push(`--archive=${archivePath}`);
    } else {
      const subDir = path.join(archivePath, parsed.dbName);
      const checkDir = existsSync(subDir) ? subDir : archivePath;
      if (readdirSync(checkDir).some((f) => f.endsWith('.gz'))) args.push('--gzip');
      args.push(archivePath);
    }
    execFileSync('mongorestore', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    return { backend: 'cli', dbName: targetDb, collections: Object.keys(parsed.collections) };
  }

  await writeCollectionsToDatabase(targetUri, parsed.collections, { env });
  return { backend: 'driver', dbName: targetDb, collections: Object.keys(parsed.collections) };
}
