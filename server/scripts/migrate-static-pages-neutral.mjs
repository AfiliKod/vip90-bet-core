// Rewrites the seeded static pages of an existing install to the 2026-12-15 texts:
// the Republic of Turkey clauses and the YEDAM helpline are removed, the bank transfer
// wording goes, and the ₺ amounts are written in USD.
// Usage: node scripts/migrate-static-pages-neutral.mjs [--commit]   (default: dry-run)
// Loads server/.env (MONGODB_URI); run with the same env as the server.
// Only lines that still match the old seed text exactly are touched, so a page an
// operator has edited keeps its wording. Idempotent: a second run changes nothing.
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { config as loadEnv } from 'dotenv';
import StaticPage from '../src/models/StaticPage.js';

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

export async function migrateStaticPages({ dryRun = true, logger = console } = {}) {
  const mode = dryRun ? 'dry-run' : 'commit';
  // The raw collection: this runs outside any tenant and must see every page.
  const pages = await StaticPage.collection.find({}, { projection: { slug: 1, tenantId: 1, sections: 1 } }).toArray();
  const changed = [];
  for (const p of pages) {
    const sections = rewriteSections(p.sections);
    if (!sections) continue;
    changed.push(p.slug);
    logger.log?.(`[static-pages] ${mode}: ${p.slug}${p.tenantId ? ` (tenant ${p.tenantId})` : ''}`);
    if (!dryRun) await StaticPage.collection.updateOne({ _id: p._id }, { $set: { sections } });
  }
  logger.log?.(`[static-pages] ${mode}: ${changed.length} of ${pages.length} page(s) ${dryRun ? 'would change' : 'changed'}`);
  return { total: pages.length, changed };
}

export async function main({ argv = process.argv.slice(2), envPath = join(__dirname, '..', '.env') } = {}) {
  const dryRun = !argv.includes('--commit');
  loadEnv({ path: envPath });
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set (server/.env or environment); refusing to use a default database');
  await mongoose.connect(uri, { autoIndex: false });
  try { await migrateStaticPages({ dryRun }); } finally { await mongoose.disconnect(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}
