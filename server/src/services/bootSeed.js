/**
 * Boot-time default data of a single-operator install (VIP levels, static pages, chat room, risk rules, segments,
 * SMS and mail templates, the default admin roles). In multi mode none of it runs at boot: these collections are
 * tenant-scoped, a boot has no tenant, and the tenancy guard refused every query (`[tenancy] unscoped …`, one error
 * line per seeder). There each tenant receives its defaults when it is provisioned (`platform/services/tenantSeed.js`)
 * and the platform roles come from the platform bootstrap migration.
 *
 * @param {{ mode: 'single'|'multi', seeders: { name: string, run: () => Promise<unknown> }[], log?: Console }} opts
 * @returns {Promise<{ skipped: boolean, failed: string[] }>} — each seeder's error is logged, never thrown
 */
export async function runBootSeed({ mode, seeders, log = console }) {
  if (mode === 'multi') {
    log.log(`[boot-seed] multi mode: ${seeders.length} single-operator default seeders skipped (each tenant is seeded at provisioning)`);
    return { skipped: true, failed: [] };
  }
  const failed = [];
  await Promise.all(seeders.map(({ name, run }) => Promise.resolve().then(run).catch((err) => {
    failed.push(name);
    log.error(`${name} error:`, err?.message ?? err);
  })));
  return { skipped: false, failed };
}
