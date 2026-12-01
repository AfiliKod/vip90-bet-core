#!/usr/bin/env node
/**
 * Stamp the default tenant on tenant-scoped documents that still have no tenantId
 * (single mode only; repair after the G3 backfill, see src/tenancy/restamp.js).
 * Idempotent: a second run reports zero. Multi mode is refused (exit 2).
 *
 *   node server/scripts/tenancy-restamp.mjs --dry-run   → counts only, writes nothing
 *   node server/scripts/tenancy-restamp.mjs             → stamps and reports counts
 */
import './lib/env.mjs';

import mongoose from 'mongoose';
import { connectDB } from '../src/db.js';
import { restampTenantId, RESTAMP_MULTI_MODE } from '../src/tenancy/restamp.js';

const dryRun = process.argv.includes('--dry-run');
let code = 0;
try {
  await connectDB();
  const report = await restampTenantId({ dryRun });
  for (const [name, { unstamped, stamped }] of Object.entries(report.collections)) {
    if (unstamped || stamped) console.log(`${name.padEnd(36)} unstamped=${unstamped} stamped=${stamped}`);
  }
  console.log(dryRun
    ? `dry run: ${report.totalUnstamped} unstamped document(s) found, nothing written (default tenant ${report.tenantId})`
    : `${report.totalStamped} document(s) stamped with the default tenant ${report.tenantId}`);
} catch (error) {
  console.error('✗', error.message);
  code = error.code === RESTAMP_MULTI_MODE ? 2 : 1;
}
try { await mongoose.disconnect(); } catch { /* already closed */ }
process.exit(code);
