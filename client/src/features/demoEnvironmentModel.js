/**
 * Environment banner state, from GET /api/demo/environment (server env).
 *
 * Fail-safe: until the server answers, and if it cannot be reached, the
 * banner is shown. The client build can also force it (VITE_DEMO_MODE,
 * default on). This flag only decides what is displayed; payment routes are
 * locked on the server (HOMOLOGATION_MODE), never by the client.
 */
export function clientDemoDefault(env = import.meta.env || {}) {
  return String(env.VITE_DEMO_MODE ?? 'true').toLowerCase() !== 'false';
}

export function shouldShowDemoBanner({ server, clientDefault }) {
  if (clientDefault) return true;
  if (!server) return true; // unknown → show
  return server.homologation === true || server.paymentsLocked === true;
}
