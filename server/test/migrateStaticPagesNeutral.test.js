const savedTenancyMode = process.env.TENANCY_MODE;
process.env.TENANCY_MODE = 'multi';

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const { default: StaticPage } = await import('../src/models/StaticPage.js');
const { DEFAULT_PAGES } = await import('../src/services/staticPages.js');
const {
  DROP_LINES,
  REPLACE_LINES,
  rewriteSections,
  matchesShippedDefault,
  classifyStaticPage,
  migrateStaticPages,
} = await import('../scripts/migrate-static-pages-neutral.mjs');

const TEST_URI = process.env.TEST_MONGO_URI || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/vip90_test_migrate_static_pages';

function dbUri(base, name) {
  const m = base.match(/^(mongodb(?:\+srv)?:\/\/[^/]+\/)([^?]*)(\?.*)?$/);
  if (!m) return base;
  return `${m[1]}${name}${m[3] || ''}`;
}

/** Builds a pre-2026-12-15 shipped default page for `slug` (inverting neutral lines back to legacy seed). */
function legacyDefaultPage(slug, { tenantId = null, legalName = 'Acme International N.V.', updatedBy = null } = {}) {
  const def = DEFAULT_PAGES.find((p) => p.slug === slug);
  assert.ok(def, `unknown default slug: ${slug}`);
  const reverseReplace = new Map(REPLACE_LINES.map(([oldLine, newLine]) => [newLine, oldLine]));
  const sections = def.sections.map((s) => {
    const content = s.content.map((line) => {
      const replaced = reverseReplace.get(line) ?? line;
      return replaced.replace('__LEGAL_NAME__', legalName);
    });
    if (slug === 'legal-terms' && s.title === '1. Genel Hükümler') {
      content.push(DROP_LINES[0]);
    }
    if (slug === 'legal-user-agreement' && s.title === '7. Uyuşmazlıkların Çözümü ve Uygulanacak Hukuk') {
      content.push(DROP_LINES[1]);
    }
    if (slug === 'legal-responsible-gaming' && s.title === '3. Yardım Kuruluşları') {
      content.unshift(DROP_LINES[2]);
    }
    return { title: s.title, content };
  });
  return {
    tenantId,
    brandId: null,
    slug: def.slug,
    category: def.category,
    route: def.route,
    title: def.title,
    intro: def.intro,
    sections,
    isEnabled: true,
    footerColumn: def.footerColumn,
    footerOrder: def.footerOrder,
    updatedBy,
  };
}

describe('migrate-static-pages-neutral (pure classification)', () => {
  it('marks unedited pre-2026-12-15 defaults as change, including __LEGAL_NAME__ substitution', () => {
    for (const slug of ['legal-terms', 'legal-user-agreement', 'legal-bonus-terms', 'legal-responsible-gaming']) {
      const page = legacyDefaultPage(slug, { legalName: 'Operator Two International N.V.' });
      const decision = classifyStaticPage(page);
      assert.equal(decision.action, 'change', slug);
      assert.equal(decision.reason, 'shipped-default', slug);
      assert.ok(matchesShippedDefault(page, decision.sections), slug);
    }
  });

  it('skips a page with updatedBy set even if it contains legacy lines', () => {
    const page = legacyDefaultPage('legal-terms', { updatedBy: new mongoose.Types.ObjectId() });
    const decision = classifyStaticPage(page);
    assert.equal(decision.action, 'skip');
    assert.equal(decision.reason, 'edited');
  });

  it('skips a page modified without updatedBy (custom wording alongside a legacy line)', () => {
    const page = legacyDefaultPage('legal-terms');
    page.sections[0].content[0] = 'Custom operator policy written by legal counsel.';
    const decision = classifyStaticPage(page);
    assert.equal(decision.action, 'skip');
    assert.equal(decision.reason, 'modified');
    // Line-level rewriteSections still sees the legacy lines, proving the guard is what protects it.
    assert.ok(rewriteSections(page.sections));
  });

  it('skips a custom slug containing a legacy line', () => {
    const page = {
      ...legacyDefaultPage('legal-terms'),
      slug: 'operator-custom-terms',
    };
    const decision = classifyStaticPage(page);
    assert.equal(decision.action, 'skip');
    assert.equal(decision.reason, 'modified');
  });
});

describe('migrate-static-pages-neutral (two tenants, MongoDB)', () => {
  const tenantA = new mongoose.Types.ObjectId();
  const tenantB = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();

  before(async () => {
    await mongoose.connect(dbUri(TEST_URI, 'vip90_test_migrate_static_pages'));
    await mongoose.connection.dropDatabase();
  });

  after(async () => {
    await StaticPage.collection.deleteMany({});
    await mongoose.disconnect();
    if (savedTenancyMode === undefined) delete process.env.TENANCY_MODE;
    else process.env.TENANCY_MODE = savedTenancyMode;
  });

  beforeEach(async () => {
    await StaticPage.collection.deleteMany({});
  });

  it('rewrites default pages for tenant B while leaving edited/customized pages of tenant A untouched', async () => {
    // Tenant A: operator-edited legal-terms (updatedBy set) + customized legal-bonus-terms (text edited without updatedBy)
    const editedTermsA = legacyDefaultPage('legal-terms', { tenantId: tenantA, updatedBy: adminId });
    editedTermsA.sections[0].content[0] = 'Tenant A custom terms header.';

    const customizedBonusA = legacyDefaultPage('legal-bonus-terms', { tenantId: tenantA, updatedBy: null });
    customizedBonusA.intro = 'Tenant A custom bonus intro written by operator.';

    // Tenant B: unedited shipped defaults for legal-terms and legal-user-agreement + already-neutral about
    const defaultTermsB = legacyDefaultPage('legal-terms', { tenantId: tenantB });
    const defaultAgreementB = legacyDefaultPage('legal-user-agreement', { tenantId: tenantB, legalName: 'Tenant B International N.V.' });
    const neutralAboutB = {
      ...DEFAULT_PAGES.find((p) => p.slug === 'about'),
      tenantId: tenantB,
      brandId: null,
      isEnabled: true,
      updatedBy: null,
    };

    await StaticPage.collection.insertMany([
      editedTermsA,
      customizedBonusA,
      defaultTermsB,
      defaultAgreementB,
      neutralAboutB,
    ]);

    const logs = [];
    const logger = { log: (msg) => logs.push(msg) };

    // 1. Dry run reports per-tenant changes and skips without mutating DB
    const dry = await migrateStaticPages({ dryRun: true, logger });
    assert.equal(dry.total, 5);
    assert.equal(dry.changed.length, 2);
    assert.equal(dry.skipped.length, 2);
    assert.equal(dry.unchanged.length, 1);

    assert.deepEqual(dry.byTenant[String(tenantA)].changed, []);
    assert.deepEqual(
      dry.byTenant[String(tenantA)].skipped,
      [
        { slug: 'legal-terms', reason: 'edited' },
        { slug: 'legal-bonus-terms', reason: 'modified' },
      ],
    );
    assert.deepEqual(dry.byTenant[String(tenantB)].changed.sort(), ['legal-terms', 'legal-user-agreement']);
    assert.deepEqual(dry.byTenant[String(tenantB)].skipped, []);
    assert.deepEqual(dry.byTenant[String(tenantB)].unchanged, ['about']);

    // Verify dry run wrote nothing
    const stillLegacyB = await StaticPage.collection.findOne({ tenantId: tenantB, slug: 'legal-terms' });
    assert.ok(stillLegacyB.sections[0].content.includes(DROP_LINES[0]));

    // 2. Commit rewrites ONLY Tenant B's default pages; Tenant A's pages stay byte-for-byte identical
    logs.length = 0;
    const committed = await migrateStaticPages({ dryRun: false, logger });
    assert.equal(committed.changed.length, 2);
    assert.equal(committed.skipped.length, 2);
    assert.equal(committed.unchanged.length, 1);

    const afterTermsA = await StaticPage.collection.findOne({ tenantId: tenantA, slug: 'legal-terms' });
    assert.deepEqual(afterTermsA.sections, editedTermsA.sections);
    assert.ok(afterTermsA.sections[0].content.includes(DROP_LINES[0]));

    const afterBonusA = await StaticPage.collection.findOne({ tenantId: tenantA, slug: 'legal-bonus-terms' });
    assert.deepEqual(afterBonusA.sections, customizedBonusA.sections);

    const afterTermsB = await StaticPage.collection.findOne({ tenantId: tenantB, slug: 'legal-terms' });
    assert.ok(!afterTermsB.sections[0].content.includes(DROP_LINES[0]));
    assert.ok(afterTermsB.sections[2].content.some((l) => l.includes('50,00 USD')));

    const afterAgreementB = await StaticPage.collection.findOne({ tenantId: tenantB, slug: 'legal-user-agreement' });
    assert.ok(!afterAgreementB.sections[6].content.includes(DROP_LINES[1]));
    assert.ok(afterAgreementB.sections[0].content[0].includes('Tenant B International N.V.'));

    // Report logs mention both tenants, changed and skipped
    assert.ok(logs.some((l) => l.includes(`tenant=${tenantA}`) && l.includes('0 changed') && l.includes('2 skipped')));
    assert.ok(logs.some((l) => l.includes(`tenant=${tenantB}`) && l.includes('2 changed') && l.includes('0 skipped')));

    // 3. Second commit is idempotent: Tenant B is now unchanged, Tenant A stays skipped
    const rerun = await migrateStaticPages({ dryRun: false, logger: { log: () => {} } });
    assert.equal(rerun.changed.length, 0);
    assert.equal(rerun.skipped.length, 2);
    assert.equal(rerun.unchanged.length, 3);
  });

  it('supports scoping to a single tenant via tenantId', async () => {
    await StaticPage.collection.insertMany([
      legacyDefaultPage('legal-terms', { tenantId: tenantA }),
      legacyDefaultPage('legal-terms', { tenantId: tenantB }),
    ]);

    const res = await migrateStaticPages({ dryRun: false, tenantId: String(tenantB), logger: { log: () => {} } });
    assert.equal(res.total, 1);
    assert.equal(res.changed.length, 1);
    assert.equal(res.changed[0].tenantId, String(tenantB));

    // Tenant A was untouched because migration was scoped to Tenant B
    const pageA = await StaticPage.collection.findOne({ tenantId: tenantA, slug: 'legal-terms' });
    assert.ok(pageA.sections[0].content.includes(DROP_LINES[0]));

    // Tenant B was rewritten
    const pageB = await StaticPage.collection.findOne({ tenantId: tenantB, slug: 'legal-terms' });
    assert.ok(!pageB.sections[0].content.includes(DROP_LINES[0]));
  });
});
