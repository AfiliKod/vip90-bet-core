/**
 * Compliance → Wallet screening (WalletScreeningSettings.jsx): the TRON status shown, `enforce` offered only when
 * the API says the provider can screen TRON, the operator policy write that changes only the TRON rule, and the
 * API's refusal shown with its own message.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TRON_RULES, POLICY_RULE_KEYS, tronStatus, tronRuleOptions, operatorTronRule, operatorPolicyWithTron, screeningErrorMessage,
} from './walletScreeningLogic.js';

const t = (key) => `<${key}>`;
const root = new URL('../../../../', import.meta.url);

describe('wallet screening tab: TRON status', () => {
  test('reads the operator view of status.tron', () => {
    assert.deepEqual(tronStatus({ tron: {
      capable: false, reason: 'provider chainalysis-oracle cannot screen TRON addresses', mode: 'enforce', rule: 'enforce', source: 'legacy', warning: 'W',
    } }), {
      capable: false, reason: 'provider chainalysis-oracle cannot screen TRON addresses', mode: 'enforce', rule: 'enforce', source: 'legacy', warning: 'W', known: true,
    });
    assert.deepEqual(tronStatus({ tron: { capable: true, reason: null } }), {
      capable: true, reason: null, mode: 'off', rule: 'monitor', source: 'default', warning: null, known: true,
    });
  });

  test('a missing answer is not capable (enforce never offered on a guess)', () => {
    for (const status of [null, undefined, {}, { tron: null }, { tron: 'x' }]) {
      const s = tronStatus(status);
      assert.equal(s.capable, false);
      assert.equal(s.known, false);
      assert.equal(s.rule, 'monitor');
    }
    assert.equal(tronStatus({ tron: { capable: 'yes' } }).capable, false, 'only true counts');
  });

  test('enforce is selectable only when the provider can screen TRON', () => {
    assert.deepEqual(tronRuleOptions({ capable: true }), [{ value: 'monitor', disabled: false }, { value: 'enforce', disabled: false }]);
    assert.deepEqual(tronRuleOptions({ capable: false }), [{ value: 'monitor', disabled: false }, { value: 'enforce', disabled: true }]);
    assert.deepEqual(tronRuleOptions(null).map((o) => o.disabled), [false, true]);
    assert.deepEqual(TRON_RULES, ['monitor', 'enforce']);
  });

  test('the operator level\'s own stated rule', () => {
    assert.equal(operatorTronRule(null), null);
    assert.equal(operatorTronRule({ rules: {} }), null);
    assert.equal(operatorTronRule({ rules: { walletScreening: { mode: 'enforce' } } }), null, 'legacy: nothing stated');
    assert.equal(operatorTronRule({ rules: { walletScreening: { mode: 'report', tron: 'enforce' } } }), 'enforce');
  });
});

describe('wallet screening tab: the policy write', () => {
  test('no operator policy yet: only the TRON rule, version 0', () => {
    assert.deepEqual(operatorPolicyWithTron(null, 'monitor'), { rules: { walletScreening: { tron: 'monitor' } }, expectedVersion: 0 });
  });

  test('keeps the operator\'s other rules and screening mode, drops stored extras, sends the version read', () => {
    const current = {
      version: 4,
      rules: {
        blockedCountries: ['US'], minimumAge: null, kycRequiredFor: ['withdraw'], blockedProducts: [],
        depositLimits: { daily: 100, weekly: null, monthly: null }, selfExclusionRequired: null,
        geoBlock: { _id: 'x', mode: 'enforce', blockedRegions: ['UA-43'], unknownCountry: null, unknownRegion: null },
        walletScreening: { mode: 'enforce', tron: 'monitor' }, _id: 'y',
      },
    };
    assert.deepEqual(operatorPolicyWithTron(current, 'enforce'), {
      rules: {
        blockedCountries: ['US'], kycRequiredFor: ['withdraw'], blockedProducts: [], depositLimits: { daily: 100 },
        geoBlock: { mode: 'enforce', blockedRegions: ['UA-43'] }, walletScreening: { mode: 'enforce', tron: 'enforce' },
      },
      expectedVersion: 4,
    });
  });

  test('every key sent is one the write schema accepts', async () => {
    const { policyRulesSchema } = await import(new URL('server/src/validators/compliance.js', root).href);
    assert.deepEqual([...POLICY_RULE_KEYS].sort(), Object.keys(policyRulesSchema.shape).sort());
    const body = operatorPolicyWithTron({ version: 1, rules: {
      blockedCountries: ['TR'], allowedCurrencies: ['USD'], depositLimits: { daily: null, weekly: 5, monthly: null },
      geoBlock: { mode: 'report', blockedRegions: [], _id: 'z' }, walletScreening: { mode: 'report', tron: null },
    } }, 'monitor');
    assert.equal(policyRulesSchema.safeParse(body.rules).success, true, JSON.stringify(policyRulesSchema.safeParse(body.rules).error?.issues));
  });

  test('refuses an unknown rule', () => {
    assert.throws(() => operatorPolicyWithTron(null, 'block'), TypeError);
  });
});

describe('wallet screening tab: messages', () => {
  test('a refused enforce shows the API\'s own message', () => {
    const message = 'walletScreening.tron "enforce" needs a TRON-capable screening provider for this operator (operator layer: provider chainalysis-oracle cannot screen TRON addresses). Configure one (chainalysis-sanctions, chainalysis-risk, trm or elliptic) or use "monitor".';
    const e = { response: { status: 409, data: { error: { code: 'SCREENING_TRON_VENDOR_REQUIRED', message } } } };
    assert.equal(screeningErrorMessage(e, t), `<admin.walletScreening.err.vendorRequired> ${message}`);
  });

  test('a version conflict is translated; other errors show the API message, else a generic text', () => {
    assert.equal(screeningErrorMessage({ response: { data: { error: { code: 'POLICY_VERSION_CONFLICT', message: 'Policy changed' } } } }, t), '<admin.walletScreening.err.versionConflict>');
    assert.equal(screeningErrorMessage({ response: { data: { error: { code: 'SCREENING_TRON_ENFORCE_OPERATOR_ONLY', message: 'only operator' } } } }, t), 'only operator');
    assert.equal(screeningErrorMessage(new Error('Network Error'), t), '<admin.walletScreening.err.generic>');
  });
});

describe('wallet screening tab: wiring', () => {
  const page = readFileSync(new URL('client/src/pages/admin/WalletScreeningSettings.jsx', root), 'utf8');
  const compliance = readFileSync(new URL('client/src/pages/admin/Compliance.jsx', root), 'utf8');

  test('is a Compliance tab', () => {
    assert.match(compliance, /\{ key: 'screening', labelKey: 'admin\.compliance\.tabScreening' \}/);
    assert.match(compliance, /tab === 'screening' && <AdminWalletScreening \/>/);
  });

  test('reads both APIs and writes the operator policy; enforce disabled from the options', () => {
    assert.match(page, /api\.get\('\/admin\/compliance\/screening'\)/);
    assert.match(page, /api\.get\('\/admin\/compliance\/policy'\)/);
    assert.match(page, /api\.put\('\/admin\/compliance\/policy', operatorPolicyWithTron\(/);
    assert.match(page, /disabled=\{o\.disabled\}/);
    assert.match(page, /disabled=\{busy \|\| enforceBlocked \|\| unchanged\}/);
  });
});
