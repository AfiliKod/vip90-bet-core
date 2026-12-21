// Geo-block (compliance/geo/): the policy rules it reads, the trusted-header rule, unknown country/region,
// exempt actions (withdrawals, closes, disputes) and the guard's enforce/report/off modes.
// Pure: no database (the policy resolver and the decision log are injected).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeRules, normalizeRules, REASONS } from '../src/compliance/rules.js';
import {
  decideGeo, effectiveGeoBlock, resolveLocation, headersTrusted, normaliseCountry, EXEMPT_ACTIONS, parseTrustedProxyCidrs,
} from '../src/compliance/geo/policy.js';
import { parseGeoTrust } from '../src/compliance/geo/trust.js';
import { createGeoGuard, GEO_BLOCKED } from '../src/compliance/geo/guard.js';
import { nullLookup } from '../src/compliance/geo/geoipLookup.js';
import { geoBlockSchema, policyRulesSchema, geoTrustSettingsSchema } from '../src/validators/compliance.js';

const quiet = { info() {}, warn() {}, error() {} };

const req = ({ country, region, peer = '127.0.0.1', ip = '203.0.113.9', user = null } = {}) => ({
  headers: { ...(country !== undefined ? { 'cf-ipcountry': country } : {}), ...(region !== undefined ? { 'cf-region-code': region } : {}) },
  socket: { remoteAddress: peer },
  ip,
  user,
});

/** Runs a middleware and resolves with the error passed to next (undefined when allowed). */
const run = (mw, r) => new Promise((resolve) => mw(r, {}, (err) => resolve(err)));

const TRUSTED = parseGeoTrust({ trustCountryHeader: 'true' });
const UNTRUSTED = parseGeoTrust({});
const rulesWith = (...levels) => mergeRules(levels);
const ENFORCE = rulesWith({ blockedCountries: ['IR', 'US'], geoBlock: { mode: 'enforce', blockedRegions: ['UA-43'] } });
const policyOf = (rules) => ({ rules, policyVersions: { platform: 3, jurisdiction: [], operator: 2 } });

// ── policy rules ───────────────────────────────────────────────────────────

test('rules: geoBlock merges to the strictest mode, the union of regions, deny wins', () => {
  const r = rulesWith(
    { geoBlock: { mode: 'report', blockedRegions: ['ua-43'], unknownCountry: 'allow' } },
    { geoBlock: { mode: 'enforce', blockedRegions: ['UA-40'], unknownRegion: 'allow' } },
    { geoBlock: { mode: 'off', unknownCountry: 'deny' } },
  );
  assert.deepEqual(r.geoBlock, { mode: 'enforce', blockedRegions: ['UA-40', 'UA-43'], unknownCountry: 'deny', unknownRegion: 'allow' });
});

test('rules: an operator cannot loosen the geo-block (mode, regions, unknown country)', () => {
  const higher = { blockedCountries: ['IR'], geoBlock: { mode: 'enforce', blockedRegions: ['UA-43'], unknownCountry: 'deny' } };
  const loosening = { blockedCountries: [], geoBlock: { mode: 'off', blockedRegions: [], unknownCountry: 'allow', unknownRegion: 'allow' } };
  const merged = rulesWith(higher, loosening);
  assert.equal(merged.geoBlock.mode, 'enforce');
  assert.deepEqual(merged.geoBlock.blockedRegions, ['UA-43']);
  assert.equal(merged.geoBlock.unknownCountry, 'deny');
  assert.deepEqual(merged.blockedCountries, ['IR']);
});

test('rules: no level says anything → off; unknown country and region default to deny once on', () => {
  const none = effectiveGeoBlock(rulesWith({}, {}));
  assert.equal(none.mode, 'off');
  const on = effectiveGeoBlock(rulesWith({ geoBlock: { mode: 'report' } }));
  assert.equal(on.unknownCountry, 'deny');
  assert.equal(on.unknownRegion, 'deny');
  assert.deepEqual(normalizeRules({ geoBlock: { mode: 'maybe', blockedRegions: ['nope', 'UA-09'] } }).geoBlock,
    { mode: null, blockedRegions: ['UA-09'], unknownCountry: null, unknownRegion: null });
});

test('validators: policy geoBlock and the platform trust setting', () => {
  assert.equal(policyRulesSchema.safeParse({ geoBlock: { mode: 'enforce', blockedRegions: ['UA-43'], unknownCountry: 'deny' } }).success, true);
  assert.equal(geoBlockSchema.safeParse({ mode: 'block' }).success, false);
  assert.equal(geoBlockSchema.safeParse({ blockedRegions: ['UKRAINE'] }).success, false);
  assert.equal(geoBlockSchema.safeParse({ extra: 1 }).success, false);
  assert.equal(geoTrustSettingsSchema.safeParse({ trustCountryHeader: true, trustedProxyCidrs: '127.0.0.1' }).success, true);
  assert.equal(geoTrustSettingsSchema.safeParse({ trustCountryHeader: 'yes' }).success, false);
});

// ── platform trust setting and where the request comes from ────────────────

test('trust: malformed values fail closed with GEO_CONFIG_INVALID', () => {
  assert.equal(parseGeoTrust({}).trustCountryHeader, false);
  assert.throws(() => parseGeoTrust({ trustCountryHeader: 'yes' }), (e) => e.code === 'GEO_CONFIG_INVALID');
  assert.throws(() => parseGeoTrust({ trustedProxyCidrs: '10.0.0.0/99' }), (e) => e.code === 'GEO_CONFIG_INVALID' && /prefix/.test(e.message));
  assert.throws(() => parseTrustedProxyCidrs('not-an-ip'), /invalid entry/);
});

test('CF-IPCountry is ignored unless the platform trusts it', async () => {
  const loc = await resolveLocation(req({ country: 'DE' }), UNTRUSTED, nullLookup);
  assert.deepEqual(loc, { country: null, region: null, source: 'none', headerIgnored: true });
  assert.equal((await resolveLocation(req({ country: 'de' }), TRUSTED, nullLookup)).country, 'DE');
});

test('with a trusted proxy list the header counts only from a listed peer', async () => {
  const trust = parseGeoTrust({ trustCountryHeader: 'true', trustedProxyCidrs: '127.0.0.1,10.0.0.0/8' });
  assert.equal(headersTrusted(req({ peer: '::ffff:127.0.0.1' }), trust), true);
  assert.equal(headersTrusted(req({ peer: '10.2.3.4' }), trust), true);
  assert.equal(headersTrusted(req({ peer: '198.51.100.7' }), trust), false);
  assert.equal((await resolveLocation(req({ country: 'DE', peer: '198.51.100.7' }), trust, nullLookup)).country, null);
});

test('Cloudflare XX (no data) and T1 (Tor) are unknown; region joins the country', async () => {
  assert.equal(normaliseCountry('XX'), null);
  assert.equal(normaliseCountry('T1'), null);
  const loc = await resolveLocation(req({ country: 'UA', region: '43' }), TRUSTED, nullLookup);
  assert.equal(loc.region, 'UA-43');
});

test('without a trusted header the GeoIP lookup is asked; the shipped stub answers unknown', async () => {
  const seen = [];
  const lookup = { name: 'test-db', async lookup(ip) { seen.push(ip); return { country: 'nl' }; } };
  const loc = await resolveLocation(req({ ip: '::ffff:203.0.113.9' }), UNTRUSTED, lookup);
  assert.deepEqual(seen, ['203.0.113.9']);
  assert.equal(loc.country, 'NL');
  assert.equal(loc.source, 'test-db');
  assert.equal((await resolveLocation(req(), UNTRUSTED, nullLookup)).country, null);
});

// ── decisions ──────────────────────────────────────────────────────────────

const geo = effectiveGeoBlock(ENFORCE);
const at = (country, region = null) => ({ country, region, source: 'cf-header' });

test('blocked country, blocked region and unknown region are refused for gated actions', () => {
  assert.deepEqual(decideGeo({ action: 'deposit', location: at('IR'), geo }),
    { allow: false, reason: REASONS.COUNTRY_BLOCKED, rule: 'blockedCountries', flags: [] });
  assert.equal(decideGeo({ action: 'play', location: at('UA', 'UA-43'), geo }).reason, REASONS.REGION_BLOCKED);
  assert.equal(decideGeo({ action: 'bet', location: at('UA'), geo }).reason, REASONS.REGION_UNKNOWN);
  assert.equal(decideGeo({ action: 'bet', location: at('UA', 'UA-30'), geo }).allow, true);
  assert.equal(decideGeo({ action: 'register', location: at('DE'), geo }).allow, true);
});

test('unknown country: denied unless a level says allow', () => {
  assert.equal(decideGeo({ action: 'deposit', location: at(null), geo }).reason, REASONS.COUNTRY_UNKNOWN);
  const lenient = effectiveGeoBlock(rulesWith({ geoBlock: { mode: 'enforce', unknownCountry: 'allow' } }));
  const d = decideGeo({ action: 'deposit', location: at(null), geo: lenient });
  assert.equal(d.allow, true);
  assert.deepEqual(d.flags, ['COUNTRY_UNKNOWN']);
});

test('withdrawals, closes, disputes, exits and login are never blocked', () => {
  for (const action of EXEMPT_ACTIONS) {
    for (const location of [at('IR'), at(null), at('UA')]) {
      assert.equal(decideGeo({ action, location, geo }).allow, true, action);
    }
  }
  assert.throws(() => decideGeo({ action: 'withdrawl', location: at('DE'), geo }), /unknown geo-block action/);
});

// ── guard (resolver and decision log injected) ─────────────────────────────

function guardFor(rules, { trust = TRUSTED, logged = [], lines = [] } = {}) {
  return createGeoGuard({
    resolvePolicy: async () => policyOf(rules),
    tenantId: () => 'tenant-1',
    trust: async () => trust,
    lookup: nullLookup,
    logDecision: async (decision, ctx) => { logged.push({ decision, ctx }); return { _id: 'd1' }; },
    log: { ...quiet, warn: (m) => lines.push(m) },
  });
}

test('enforce: 403 GEO_BLOCKED, one log line with the reason code and no IP, one decision-log row', async () => {
  const logged = []; const lines = [];
  const guard = guardFor(ENFORCE, { logged, lines });
  const err = await run(guard.middleware('deposit'), req({ country: 'IR', user: { id: 'u1' } }));
  assert.equal(err?.status, 403);
  assert.equal(err?.code, GEO_BLOCKED);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /tenant=tenant-1 action=deposit reason=COUNTRY_BLOCKED country=IR region=- source=cf-header user=u1/);
  assert.doesNotMatch(lines[0], /203\.0\.113\.9/);
  assert.equal(logged.length, 1);
  assert.deepEqual(logged[0].decision.reasons, [{ code: 'COUNTRY_BLOCKED', rule: 'blockedCountries' }]);
  assert.equal(logged[0].decision.allowed, false);
  assert.deepEqual(logged[0].decision.policyVersions, { platform: 3, jurisdiction: [], operator: 2 });
  assert.deepEqual(logged[0].ctx, { tenantId: 'tenant-1', subjectId: 'u1', source: 'geo.deposit' });
  assert.equal(await run(guard.middleware('deposit'), req({ country: 'DE' })), undefined);
  assert.equal(logged.length, 1, 'an allowed request is not logged');
});

test('a spoofed CF-IPCountry from an untrusted origin does not unlock an enforced request', async () => {
  const guard = guardFor(ENFORCE, { trust: UNTRUSTED });
  assert.equal((await run(guard.middleware('register'), req({ country: 'DE' })))?.code, GEO_BLOCKED);
});

test('report mode logs and lets through; off does nothing; exempt actions pass in enforce', async () => {
  const logged = []; const lines = [];
  const report = guardFor(rulesWith({ blockedCountries: ['IR'], geoBlock: { mode: 'report' } }), { logged, lines });
  assert.equal(await run(report.middleware('deposit'), req({ country: 'IR' })), undefined);
  assert.match(lines[0], /report only/);
  assert.equal(logged[0].decision.allowed, true);
  assert.equal(logged[0].decision.reasons[0].code, 'COUNTRY_BLOCKED');
  const off = guardFor(rulesWith({ blockedCountries: ['IR'] }), { logged });
  assert.equal(await run(off.middleware('deposit'), req({ country: 'IR' })), undefined);
  assert.equal(logged.length, 1);
  const enforce = guardFor(ENFORCE);
  for (const action of ['withdraw', 'close', 'dispute', 'login', 'exit']) {
    assert.equal(await run(enforce.middleware(action), req({ country: 'IR' })), undefined, action);
  }
  assert.throws(() => enforce.middleware('payout'), /unknown geo-block action/);
});

test('fail closed: an unreadable policy or trust setting refuses with 503', async () => {
  const noPolicy = createGeoGuard({ resolvePolicy: async () => { throw Object.assign(new Error('down'), { status: 503, code: 'COMPLIANCE_POLICY_UNAVAILABLE' }); }, tenantId: () => null, log: quiet, logDecision: null });
  assert.equal((await run(noPolicy.middleware('register'), req({ country: 'DE' })))?.status, 503);
  const badTrust = createGeoGuard({ resolvePolicy: async () => policyOf(ENFORCE), tenantId: () => null, trust: async () => parseGeoTrust({ trustCountryHeader: 'maybe' }), log: quiet, logDecision: null });
  const err = await run(badTrust.middleware('register'), req({ country: 'DE' }));
  assert.equal(err?.status, 503);
  assert.equal(err?.code, 'GEO_CONFIG_INVALID');
});

test('registrationAllowed answers for a sign-in that would create an account', async () => {
  const guard = guardFor(ENFORCE);
  assert.equal(await guard.registrationAllowed(req({ country: 'US' })), false);
  assert.equal(await guard.registrationAllowed(req({ country: 'BR' })), true);
});
