#!/usr/bin/env node
/**
 * K4 — Migration CLI: bekleyen migration'ları sırayla, idempotent uygular.
 *
 * Kullanım:
 *   node scripts/migrate.js                 → tüm bekleyenler
 *   node scripts/migrate.js --to 0.3.0      → hedef sürüme kadar
 *   node scripts/migrate.js --list [--json] → nothing is applied: lists every migration as
 *                                             applied / pending / deferred (with the reason)
 *
 * Kurulum sonrası ilk koşu K2 sihirbazı tarafından tetiklenebilir ya da
 * operatör bir kez çalıştırır; tekrar çalıştırmak güvenlidir (idempotent).
 */
import './lib/env.mjs';

import { connectDB } from '../src/db.js';
import mongoose from 'mongoose';
import { discoverMigrations } from '../migrations/index.js';
import { createMigrationRunner } from '../migrations/runner.js';

const toIndex = process.argv.indexOf('--to');
const targetVersion = toIndex !== -1 ? process.argv[toIndex + 1] : undefined;
const listOnly = process.argv.includes('--list');
const asJson = process.argv.includes('--json');

function printReport(report) {
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  for (const m of report.applied) console.log(`applied   ${m.name} (${m.version})`);
  for (const m of report.pending) {
    console.log(`pending   ${m.name} (${m.version})${m.after ? `: runs after ${m.after} (now: ${m.reason})` : ''}`);
  }
  for (const m of report.deferred) console.log(`deferred  ${m.name} (${m.version}): ${m.reason}`);
  for (const m of report.beyondTarget) console.log(`beyond    ${m.name} (${m.version}): above --to ${targetVersion}`);
  for (const name of report.unknown) console.log(`unknown   ${name}: recorded, but no installed migration has this name`);
  console.log(`Summary: ${report.applied.length} applied, ${report.pending.length} pending, ${report.deferred.length} deferred`
    + `${report.beyondTarget.length ? `, ${report.beyondTarget.length} beyond target` : ''}`
    + `${report.unknown.length ? `, ${report.unknown.length} unknown` : ''}`);
}

try {
  await connectDB();
  // CORE migrations plus those of installed product modules (manifest `migrationsDir`, run as
  // `<moduleKey>:<file>` after CORE's); discovery imports the module manifests like app boot does.
  const migrations = await discoverMigrations();
  const Migration = (await import('../src/models/Migration.js')).default;

  const runner = createMigrationRunner({
    migrations,
    getApplied: async () => (await Migration.find().select('name').lean()).map(r => r.name),
    markApplied: async ({ name, version }) => {
      await Migration.updateOne({ name }, { $setOnInsert: { name, version } }, { upsert: true });
    },
  });

  if (listOnly) {
    printReport(await runner.report({ targetVersion }));
    await mongoose.disconnect();
    process.exit(0);
  }

  const result = await runner.applyAll({ targetVersion });
  for (const m of result.applied) console.log(`✔ ${m.name} (${m.version}) uygulandı`);
  for (const m of result.deferred || []) console.log(`… ${m.name} (${m.version}) bu kurulumda henüz koşamaz, bekliyor`);
  console.log(`Özet: ${result.applied.length} uygulandı, ${result.skipped} zaten uygundu, ${(result.deferred || []).length} bekliyor`);
  await mongoose.disconnect();
  process.exit(0);
} catch (e) {
  console.error('✗ Migration hatası:', e.message);
  // Bağlantıyı kapatmadan çıkmak askıda kalan işlemleri bırakır — temiz çık.
  try { await mongoose.disconnect(); } catch {}
  process.exit(1);
}
