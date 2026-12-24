/**
 * What this process runs (`ROLE`), for a deployment with more than one app server
 * (docs/product/02-yapilandirma.md, "Several app servers").
 *
 * - `all` (default) — HTTP API, Socket.IO and the background jobs: a single-server install, unchanged.
 * - `web` — HTTP API and Socket.IO only. Any number of these behind the load balancer (needs `REDIS_URL`).
 * - `worker` — the background jobs only: the platform schedulers (under the `platform:schedulers` lease) and
 *   the product modules' jobs (`extensions.startJobs`; each module leases its own work). No public HTTP port;
 *   with `WORKER_HEALTH_PORT` set it answers `GET /healthz` there. Start it with `node src/worker.js`
 *   (`npm run worker`, sets `ROLE=worker`) or `ROLE=worker node src/server.js`.
 *
 * The role decides only whether this process takes part; which process actually runs a job is decided by the
 * leases, so two `worker` (or `all`) processes never run the same job at once.
 */
export const ROLES = Object.freeze(['all', 'web', 'worker']);

/** The role from `ROLE`; anything other than all / web / worker is a configuration error. */
export function processRole(env = process.env) {
  const raw = String(env.ROLE ?? '').trim().toLowerCase();
  if (!raw) return 'all';
  if (!ROLES.includes(raw)) throw new Error(`ROLE must be one of ${ROLES.join(', ')} (got "${env.ROLE}")`);
  return raw;
}

/** Serves HTTP and Socket.IO to clients. */
export const servesHttp = (role) => role === 'all' || role === 'web';
/** Runs background jobs (competes for the job leases; starts the product modules' jobs). */
export const runsJobs = (role) => role === 'all' || role === 'worker';

/**
 * `PLATFORM_JOBS` — `on` (default) or `off`: whether this jobs process also competes for the platform
 * schedulers (cleanup, bonus/KYC expiry, tournaments, scheduled mail/SMS, daily stats, reconciliation, …).
 * Off on a worker that should run only the product modules' jobs (for example a machine kept for the NC
 * module's chain listener and dispute watcher).
 */
export function platformJobsEnabled(env = process.env) {
  const raw = String(env.PLATFORM_JOBS ?? '').trim().toLowerCase();
  if (!raw || raw === 'on' || raw === 'true' || raw === '1') return true;
  if (raw === 'off' || raw === 'false' || raw === '0') return false;
  throw new Error(`PLATFORM_JOBS must be on or off (got "${env.PLATFORM_JOBS}")`);
}
