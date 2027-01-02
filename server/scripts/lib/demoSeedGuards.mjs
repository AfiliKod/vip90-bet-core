/** Pure guards for scripts/demo-homologation-seed.mjs (tested in test/demoSeedGuards.test.js). */
import { isHomologationMode } from '../../src/middleware/homologationLock.js';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function assertSafeEnvironment(env = process.env, argv = process.argv) {
  const problems = [];
  if (!isHomologationMode(env)) problems.push('HOMOLOGATION_MODE must be true');
  if (String(env.TENANCY_MODE || 'single').toLowerCase() === 'multi') problems.push('TENANCY_MODE=multi is not supported');
  if (env.NODE_ENV === 'production') problems.push('NODE_ENV=production is not allowed');
  const uri = String(env.MONGODB_URI || '');
  const host = (uri.match(/^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/,?]+)/)?.[1] || '').replace(/:\d+$/, '');
  if (!uri) problems.push('MONGODB_URI is not set');
  else if (!LOOPBACK.has(host) && !argv.includes('--allow-non-loopback')) problems.push(`MONGODB_URI host "${host}" is not loopback`);
  return problems;
}

export function demoEmail(username) {
  return `${String(username).toLowerCase()}@demo.local`;
}

export function checkPassword(pw) {
  return typeof pw === 'string' && pw.length >= 8 && pw.length <= 128 && /[A-Z]/.test(pw) && /[0-9]/.test(pw);
}
