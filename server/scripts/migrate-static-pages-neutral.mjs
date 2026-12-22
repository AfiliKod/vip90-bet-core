// Rewrites the seeded static pages of an existing install to the 2026-12-15 texts:
// the Republic of Turkey clauses and the YEDAM helpline are removed, the bank transfer
// wording goes, and the ₺ amounts are written in USD.
// Usage: node scripts/migrate-static-pages-neutral.mjs [--commit] [--tenant <id>]   (default: dry-run)
// Loads server/.env (MONGODB_URI); run with the same env as the server.
// Scoped per tenant: operator-edited or customized pages are never overwritten. Only pages
// that have never been edited (`updatedBy == null`) and whose entire title, intro, and
// sections still match the shipped pre-2026-12-15 default text are rewritten.
// Idempotent: a second run changes nothing.
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { config as loadEnv } from 'dotenv';
import StaticPage from '../src/models/StaticPage.js';
import { DEFAULT_PAGES } from '../src/services/staticPages.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Seed lines removed outright. */
export const DROP_LINES = [
  "Türkiye Cumhuriyeti sınırları içinde online bahis ve casino hizmetleri yasal düzenlemeye tabi değildir; kullanıcı kendi yargı alanının yasalarına uyacağını taahhüt eder.",
  "Türkiye Cumhuriyeti sınırları içinde online bahis ve casino hizmetleri yasal düzenlemeye tabi değildir; üye kendi yargı alanının yasalarına uyacağını taahhüt eder.",
  "Türkiye — YEDAM: 0 (312) 580 80 80 — yedam.saglik.gov.tr",
];

/** Seed lines replaced: [old, new]. */
export const REPLACE_LINES = [
  ["Kumar bağımlılığı yardım hatları: YEDAM (Yeme Bozukluğu ve Kumar Bağımlılığı Tedavi Merkezi), GamCare, Gambling Therapy.",
   "Kumar bağımlılığı yardım hatları: GamCare, Gambling Therapy."],
  ["Çekim talepleri 24 saat içinde işleme alınır; banka transferi 1-3 iş günü sürebilir.",
   "Çekim talepleri 24 saat içinde işleme alınır."],
  ["Kapatılmış hesap bakiyesi, doğrulama sonrası belirtilen banka hesabına iade edilir.",
   "Kapatılmış hesap bakiyesi, doğrulama sonrası oyuncunun belirttiği ödeme yöntemine iade edilir."],
  ["Minimum para yatırma: ₺50,00 · Minimum çekim: ₺100,00 · Maksimum çekim: KYC seviyesine göre değişir.",
   "Minimum para yatırma: 50,00 USD · Minimum çekim: 100,00 USD · Maksimum çekim: KYC seviyesine göre değişir."],
  ["Casino slot: 0.5 (50%) — örn. ₺100,00 bahis = ₺50,00 çevrim",
   "Casino slot: 0.5 (50%) — örn. 100,00 USD bahis = 50,00 USD çevrim"],
  ["Bonus aktifken maksimum bahis: ₺50,00 (slot) / ₺100,00 (spor)",
   "Bonus aktifken maksimum bahis: 50,00 USD (slot) / 100,00 USD (spor)"],
];

const REPLACE = new Map(REPLACE_LINES);
const DROP = new Set(DROP_LINES);
const SHIPPED_DEFAULTS = new Map(DEFAULT_PAGES.map((p) => [p.slug.toLowerCase(), p]));

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesDefaultLine(defLine, actualLine) {
  if (typeof actualLine !== 'string') return false;
  if (defLine === actualLine) return true;
  if (!defLine.includes('__LEGAL_NAME__')) return false;
  if (/[\r\n]/.test(actualLine)) return false;
  const pattern = '^' + defLine.split('__LEGAL_NAME__').map(escapeRegex).join('.+') + '$';
  return new RegExp(pattern).test(actualLine);
}

/** Returns the new sections, or null when nothing matches. Pure. */
export function rewriteSections(sections) {
  let changed = false;
  const next = (sections || []).map((s) => {
    const content = [];
    for (const line of s.content || []) {
      if (DROP.has(line)) { changed = true; continue; }
      if (REPLACE.has(line)) { changed = true; content.push(REPLACE.get(line)); continue; }
      content.push(line);
    }
    return { ...s, content };
  });
  return changed ? next : null;
}

/**
 * Checks whether `page` (once legacy lines are rewritten to `rewrittenSections`) matches
 * the shipped default page for its slug in full (title, intro, section titles and content).
 * Pure: allows `__LEGAL_NAME__` substituted with any seeded brand legal name.
 */
export function matchesShippedDefault(page, rewrittenSections) {
  const def = SHIPPED_DEFAULTS.get(String(page?.slug || '').toLowerCase());
  if (!def) return false;
  if (page.title !== def.title) return false;
  if ((page.intro ?? '') !== (def.intro ?? '')) return false;
  if (!Array.isArray(rewrittenSections) || rewrittenSections.length !== def.sections.length) return false;
  for (let i = 0; i < def.sections.length; i += 1) {
    const defSec = def.sections[i];
    const actSec = rewrittenSections[i];
    if (!actSec || actSec.title !== defSec.title) return false;
    const actContent = Array.isArray(actSec.content) ? actSec.content : [];
    if (actContent.length !== defSec.content.length) return false;
    for (let j = 0; j < defSec.content.length; j += 1) {
      if (!matchesDefaultLine(defSec.content[j], actContent[j])) return false;
    }
  }
  return true;
}

/**
 * Decides what to do with a single static page record. Pure.
 * - `edited`: `updatedBy` is set (operator saved/touched the page) -> never overwrite.
 * - `no-legacy-lines`: no legacy TR/TRY/bank lines found -> unchanged.
 * - `modified`: content diverges from the shipped default text -> never overwrite.
 * - `shipped-default`: never edited and matches the shipped default text -> rewrite.
 */
export function classifyStaticPage(page) {
  if (page?.updatedBy != null) {
    return { action: 'skip', reason: 'edited', sections: null };
  }
  const sections = rewriteSections(page?.sections);
  if (!sections) {
    return { action: 'unchanged', reason: 'no-legacy-lines', sections: null };
  }
  if (!matchesShippedDefault(page, sections)) {
    return { action: 'skip', reason: 'modified', sections: null };
  }
  return { action: 'change', reason: 'shipped-default', sections };
}

function tenantFilterFor(tenantId) {
  if (!tenantId) return {};
  const id = typeof tenantId === 'string' && mongoose.Types.ObjectId.isValid(tenantId)
    ? new mongoose.Types.ObjectId(tenantId)
    : tenantId;
  return { tenantId: id };
}

export async function migrateStaticPages({ dryRun = true, tenantId = null, logger = console } = {}) {
  const mode = dryRun ? 'dry-run' : 'commit';
  const query = tenantFilterFor(tenantId);
  // The raw collection: runs across every tenant (or one tenant when scoped) and
  // inspects updatedBy/title/intro/sections so operator-written pages stay untouched.
  const pages = await StaticPage.collection.find(
    query,
    { projection: { slug: 1, tenantId: 1, title: 1, intro: 1, sections: 1, updatedBy: 1 } },
  ).toArray();

  const changed = [];
  const skipped = [];
  const unchanged = [];
  const byTenant = {};

  const bucketOf = (tenantKey) => {
    if (!byTenant[tenantKey]) byTenant[tenantKey] = { changed: [], skipped: [], unchanged: [] };
    return byTenant[tenantKey];
  };

  for (const p of pages) {
    const tenantKey = p.tenantId ? String(p.tenantId) : 'default';
    const bucket = bucketOf(tenantKey);
    const decision = classifyStaticPage(p);

    if (decision.action === 'unchanged') {
      unchanged.push({ tenantId: tenantKey, slug: p.slug });
      bucket.unchanged.push(p.slug);
      continue;
    }

    if (decision.action === 'skip') {
      skipped.push({ tenantId: tenantKey, slug: p.slug, reason: decision.reason });
      bucket.skipped.push({ slug: p.slug, reason: decision.reason });
      logger.log?.(`[static-pages] ${mode} skip (${decision.reason}): ${p.slug} (tenant ${tenantKey})`);
      continue;
    }

    if (!dryRun) {
      const res = await StaticPage.collection.updateOne(
        { _id: p._id, updatedBy: null },
        { $set: { sections: decision.sections } },
      );
      if (res.matchedCount === 0) {
        skipped.push({ tenantId: tenantKey, slug: p.slug, reason: 'edited' });
        bucket.skipped.push({ slug: p.slug, reason: 'edited' });
        logger.log?.(`[static-pages] ${mode} skip (edited meanwhile): ${p.slug} (tenant ${tenantKey})`);
        continue;
      }
    }

    changed.push({ tenantId: tenantKey, slug: p.slug });
    bucket.changed.push(p.slug);
    logger.log?.(`[static-pages] ${mode} change: ${p.slug} (tenant ${tenantKey})`);
  }

  for (const [tenantKey, t] of Object.entries(byTenant)) {
    logger.log?.(
      `[static-pages] ${mode} tenant=${tenantKey}: `
      + `${t.changed.length} ${dryRun ? 'would change' : 'changed'}, `
      + `${t.skipped.length} skipped, ${t.unchanged.length} unchanged`,
    );
  }
  logger.log?.(
    `[static-pages] ${mode}: ${changed.length} of ${pages.length} page(s) `
    + `${dryRun ? 'would change' : 'changed'}, ${skipped.length} skipped, ${unchanged.length} unchanged`,
  );
  return { total: pages.length, changed, skipped, unchanged, byTenant };
}

function parseTenantArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--tenant' && argv[i + 1]) return argv[i + 1];
    if (argv[i].startsWith('--tenant=')) return argv[i].slice('--tenant='.length);
  }
  return null;
}

export async function main({ argv = process.argv.slice(2), envPath = join(__dirname, '..', '.env') } = {}) {
  const dryRun = !argv.includes('--commit');
  const tenantId = parseTenantArg(argv);
  loadEnv({ path: envPath });
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set (server/.env or environment); refusing to use a default database');
  await mongoose.connect(uri, { autoIndex: false });
  try { await migrateStaticPages({ dryRun, tenantId }); } finally { await mongoose.disconnect(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}
