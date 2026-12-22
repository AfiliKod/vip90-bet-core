/**
 * Mock screening provider: development, tests and testnet demos only — `loadScreeningConfig` refuses it
 * with NODE_ENV=production unless the platform's testnet demo override applies (./config.js).
 *
 * Its whole answer is a red list: `denylist.json` plus the comma-separated `SCREENING_DENYLIST` (read per
 * call, so a demo can show a screened-out wallet without editing the file). Every other wallet is clear.
 * A real provider has no such local overlay.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const key = (address) => {
  const s = String(address || '').trim();
  return s.startsWith('0x') || s.startsWith('0X') ? s.toLowerCase() : s;
};
const shipped = new Set(require('./denylist.json').map(key));

/**
 * @param {string} address
 * @param {Record<string, string|undefined>} [env]
 */
export function isMockDenied(address, env = process.env) {
  const wallet = key(address);
  if (shipped.has(wallet)) return true;
  const extra = String(env.SCREENING_DENYLIST || '').split(',').map((a) => key(a)).filter(Boolean);
  return extra.includes(wallet);
}

/** Provider interface (./index.js). */
export function createMockProvider({ env = process.env } = {}) {
  return {
    name: 'mock',
    async screen(address) {
      if (isMockDenied(address, env)) return { decision: 'blocked', reasons: ['SANCTIONED_ADDRESS'], providerRef: null };
      return { decision: 'clear', reasons: ['MOCK_PROVIDER'], providerRef: null };
    },
  };
}
