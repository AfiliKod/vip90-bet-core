// Shared by the k6 script and the token helper: the load test runs against staging only.
// BASE_URL is required and nothing here names a production host. A host is accepted when one of its
// labels says it is not production (staging, stage, stg, test, load, perf, local) or it is a loopback
// address. Any other host needs ALLOW_HOST set to exactly that host, a deliberate, per-run choice.

const NON_PRODUCTION_LABEL = /(^|[.-])(staging|stage|stg|test|load|perf|local|localhost)([.-]|$)/i;
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i;

export function stagingBaseUrl(env) {
  const raw = String(env.BASE_URL || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('BASE_URL is required (the staging server, e.g. https://staging.example.test)');
  const m = /^(https?):\/\/([^/:?#]+)(:\d+)?$/i.exec(raw);
  if (!m) throw new Error(`BASE_URL must be scheme://host[:port] with no path, got "${raw}"`);
  const host = m[2].toLowerCase();
  const allowed = NON_PRODUCTION_LABEL.test(host) || LOOPBACK.test(host)
    || (env.ALLOW_HOST && String(env.ALLOW_HOST).trim().toLowerCase() === host);
  if (!allowed) {
    throw new Error(`refusing to load-test ${host}: it does not look like staging. `
      + 'Use a staging host, or set ALLOW_HOST to exactly this host if it really is a non-production server.');
  }
  return { baseUrl: raw, host, wsBase: raw.replace(/^http/i, 'ws') };
}
