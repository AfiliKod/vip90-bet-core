#!/usr/bin/env node
/**
 * Homologation demo seed (local only). Idempotent.
 *
 *   HOMOLOGATION_MODE=true DEMO_PLAYER_PASSWORD='…' node server/scripts/demo-homologation-seed.mjs
 *
 * Creates, if missing:
 *   - the first-run site settings (same as scripts/seed.js, no admin user);
 *   - one fictitious player (DEMO_PLAYER_USERNAME, default demo_player,
 *     email <username>@demo.local — the .local domain is mail-suppressed by default);
 *   - one demo credit on that player through the ledger service (adjustBalance +
 *     createTransaction in one MongoDB transaction, idempotency key per user),
 *     labelled as demo money (type admin_adjustment, source system);
 *   - the site default language (DEMO_DEFAULT_LOCALE, default pt) through the same
 *     store the admin panel uses;
 *   - optionally the site name (DEMO_SITE_NAME, max 60 chars) as branding.siteName,
 *     through the same setter as the admin branding panel (no logo is generated).
 *
 * Refuses to run unless HOMOLOGATION_MODE=true, TENANCY_MODE is not multi,
 * NODE_ENV is not production and MONGODB_URI points at a loopback host
 * (override the last check with --allow-non-loopback). It never touches real
 * accounts: an existing user with the same username but another email
 * stops the script.
 *
 * The player is NOT flagged isSeed: the core refuses logins for isSeed accounts
 * (synthetic-data accounts, controllers/auth.js) and that control is kept.
 * Ownership is recognised by the reserved address <username>@demo.local.
 */
import './lib/env.mjs';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { seedFirstRun } from '../src/health/seed.js';
import User from '../src/models/User.js';
import Setting from '../src/models/Setting.js';
import Transaction from '../src/models/Transaction.js';
import { adjustBalance, createTransaction } from '../src/services/ledger.js';
import { localeStore } from '../src/services/localeLive.js';
import { setBrandingField } from '../src/branding/index.js';
import Tenant from '../src/models/Tenant.js';
import { setDefaultTenantId } from '../src/tenancy/defaultTenantId.js';
import { assertSafeEnvironment, checkPassword, demoEmail } from './lib/demoSeedGuards.mjs';

async function main() {
  const problems = assertSafeEnvironment();
  if (problems.length) {
    console.error(`✗ demo seed refused:\n  - ${problems.join('\n  - ')}`);
    process.exit(2);
  }
  const username = (process.env.DEMO_PLAYER_USERNAME || 'demo_player').trim();
  if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) throw new Error('DEMO_PLAYER_USERNAME must be 3–30 letters, digits or _');
  let password = process.env.DEMO_PLAYER_PASSWORD;
  let generated = false;
  if (!password) { password = `Demo${randomBytes(9).toString('base64url')}7`; generated = true; }
  if (!checkPassword(password)) throw new Error('DEMO_PLAYER_PASSWORD needs 8–128 chars, an uppercase letter and a digit');
  const amount = Number(process.env.DEMO_PLAYER_BALANCE ?? 1000);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000) throw new Error('DEMO_PLAYER_BALANCE must be between 0 and 1000000');
  const locale = (process.env.DEMO_DEFAULT_LOCALE || 'pt').trim();
  const siteName = (process.env.DEMO_SITE_NAME || '').trim();
  if (siteName.length > 60) throw new Error('DEMO_SITE_NAME must be at most 60 characters');

  await mongoose.connect(process.env.MONGODB_URI);
  try {
    // Same stamping the server does at single-mode boot, so scoped settings
    // (language, site name) land on the default tenant and are read back.
    const defaultTenant = await Tenant.findOne({ isDefault: true }).select('_id').lean();
    if (defaultTenant) setDefaultTenantId(defaultTenant._id);

    const r = await seedFirstRun({ settingModel: Setting, userModel: User });
    for (const k of r.seeded) console.log(`✔ settings: ${k}`);

    const email = demoEmail(username);
    let user = await User.findOne({ username });
    if (user && user.email !== email) throw new Error(`user "${username}" exists and is not the demo account — refusing to touch it`);
    if (!user) {
      const now = new Date();
      user = await User.create({
        username,
        email,
        password,
        emailVerified: true,
        acceptedTermsAt: now,
        ageConfirmedAt: now,
        consentVersion: 'demo',
      });
      console.log(`✔ demo player created: ${username}`);
      if (generated) console.log(`  generated password (shown once): ${password}`);
    } else {
      console.log(`• demo player exists: ${username} (password unchanged)`);
    }

    const idempotencyKey = `demo-homologation:initial-credit:${user._id}`;
    const existing = await Transaction.findOne({ idempotencyKey });
    if (existing || amount === 0) {
      console.log('• demo credit already applied (or amount 0)');
    } else {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const res = await adjustBalance(user._id, amount, { session });
          if (!res) throw new Error('demo player disappeared during seeding');
          const { transaction } = await createTransaction({
            userId: user._id,
            type: 'admin_adjustment',
            amount,
            balanceBefore: res.balanceBefore,
            balanceAfter: res.balanceAfter,
            source: 'system',
            note: 'Demo balance — no real money (homologation seed)',
            metadata: { seed: 'demo-homologation' },
            idempotencyKey,
          }, { session });
          if (!transaction) throw new Error('ledger did not record the demo credit');
        });
      } finally {
        await session.endSession();
      }
      console.log(`✔ demo credit applied: ${amount}`);
    }

    try {
      await localeStore.set(locale, null);
      console.log(`✔ site default language: ${locale}`);
    } catch (e) {
      console.log(`• default language not set (${e.message})`);
    }

    if (siteName) {
      await setBrandingField('siteName', siteName, null);
      console.log(`✔ site name (branding.siteName): ${siteName}`);
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error(`✗ demo seed failed: ${e.message}`); process.exit(1); });
}
