/**
 * Background-job process for a deployment with several app servers: `node src/worker.js` (or `npm run worker`).
 *
 * The same boot as `server.js` with `ROLE=worker`: no public HTTP port, no socket namespaces; it competes for
 * the platform schedulers' lease (`PLATFORM_JOBS`, default on) and starts the product modules' jobs, which lease
 * their own work (config/role.js, scale/jobLease.js). See docs/product/02-yapilandirma.md, "Several app servers".
 */
if (process.env.ROLE && process.env.ROLE.trim().toLowerCase() !== 'worker') {
  console.warn(`[worker] ROLE=${process.env.ROLE} ignored: src/worker.js always runs ROLE=worker`);
}
process.env.ROLE = 'worker';
await import('./server.js');
