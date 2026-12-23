#!/usr/bin/env node
/**
 * Synthetic legacy fixture L1 (`legacyBet2026_10`).
 *
 * Builds a pre-tenancy (2026-10) single-operator install shape directly in a
 * test database using raw collection writes (bypassing current Mongoose model
 * hooks and default `tenantId` / `scope` fields):
 *   - No `tenants`, `domains`, `staffaccounts`, `roleassignments`, or `migrations`.
 *   - Legacy `roles` with global `name_1` unique index and unscoped role documents
 *     whose names match tenant role templates (`admin`, `finance`, `support`,
 *     `casino_manager`, `content_manager`) plus `super_admin`.
 *   - Legacy `users` without `tenantId` or `staffMigratedAt`: a super admin,
 *     a support admin, two active players, and two `isSeed: true` demo users
 *     sharing a known legacy seed password hash (for migration 0003).
 *   - Legacy `settings` with global `key_1` unique index and rows without
 *     `tenantId`, `scope`, or `brandId` (both platform-bound and tenant-bound keys).
 *   - Legacy `auditlogs` / `adminactions` with the 365-day `createdAt` TTL they were built with
 *     (before `AUDIT_RETENTION_DAYS`).
 *   - The legacy brand lists one domain with a scheme and a port (G1 must store its bare host).
 *   - Legacy `brands`, `events`, `transactions`, `transactions_dedupe_archive`,
 *     `bets`, `casinorounds` (including in-house rounds), `inhouseplaysessions`,
 *     and `inhousecallbackreceipts` without `tenantId`.
 *
 * Safe to commit: uses deterministic ObjectIds, `*.example.com` e-mails, and
 * synthetic test credentials only.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BSON, MongoClient } from 'mongodb';
import { assertSafeTestUri } from '../guard.mjs';
import { bcrypt } from '../lib/serverDeps.mjs';
import { dbNameOf } from '../lib/uri.mjs';

const { ObjectId } = BSON;

export const LEGACY_FIXTURE_CREDENTIALS = Object.freeze({
  superAdminUsername: 'legacy_superadmin',
  superAdminEmail: 'superadmin@legacy.example.com',
  superAdminPassword: 'LegacyAdmin!Pass2026',
  supportAdminUsername: 'legacy_support',
  supportAdminEmail: 'support@legacy.example.com',
  supportAdminPassword: 'LegacySupport!Pass2026',
  player1Username: 'legacy_player1',
  player1Email: 'player1@legacy.example.com',
  player1Password: 'LegacyPlayer1!Pass2026',
  player2Username: 'legacy_player2',
  player2Email: 'player2@legacy.example.com',
  player2Password: 'LegacyPlayer2!Pass2026',
  legacySeedPlaintext: 'legacy_known_seed_password_2026_10',
});

export const LEGACY_FIXTURE_IDS = Object.freeze({
  roles: Object.freeze({
    super_admin: '670f10000000000000000001',
    admin: '670f10000000000000000002',
    finance: '670f10000000000000000003',
    support: '670f10000000000000000004',
    casino_manager: '670f10000000000000000005',
    content_manager: '670f10000000000000000006',
  }),
  users: Object.freeze({
    superAdmin: '670f20000000000000000001',
    supportAdmin: '670f20000000000000000002',
    player1: '670f20000000000000000003',
    player2: '670f20000000000000000004',
    seed1: '670f20000000000000000005',
    seed2: '670f20000000000000000006',
  }),
  brand: '670f30000000000000000001',
  event: '670f40000000000000000001',
});

let cachedHashes = null;
function getFixtureHashes() {
  if (!cachedHashes) {
    cachedHashes = {
      superAdmin: bcrypt.hashSync(LEGACY_FIXTURE_CREDENTIALS.superAdminPassword, 10),
      supportAdmin: bcrypt.hashSync(LEGACY_FIXTURE_CREDENTIALS.supportAdminPassword, 10),
      player1: bcrypt.hashSync(LEGACY_FIXTURE_CREDENTIALS.player1Password, 10),
      player2: bcrypt.hashSync(LEGACY_FIXTURE_CREDENTIALS.player2Password, 10),
      seed: bcrypt.hashSync(LEGACY_FIXTURE_CREDENTIALS.legacySeedPlaintext, 10),
    };
  }
  return cachedHashes;
}

/**
 * Populate `db` with the pre-tenancy L1 install shape.
 * Expects `db` to be an empty / freshly dropped test database.
 *
 * @param {import('mongodb').Db} db
 */
export async function buildLegacyFixture(db) {
  const hashes = getFixtureHashes();
  const baseDate = new Date('2026-10-15T12:00:00.000Z');
  const earlierDate = new Date('2026-10-10T09:30:00.000Z');

  // 1. Legacy permissions
  const permissions = db.collection('permissions');
  await permissions.createIndex({ key: 1 }, { unique: true, name: 'key_1' });
  const permDocs = [
    {
      _id: new ObjectId('670f01000000000000000001'),
      key: 'users:read',
      description: 'View player accounts',
      category: 'users',
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
    {
      _id: new ObjectId('670f01000000000000000002'),
      key: 'finance:read',
      description: 'View financial transactions',
      category: 'finance',
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
    {
      _id: new ObjectId('670f01000000000000000003'),
      key: 'tickets:manage',
      description: 'Handle support tickets',
      category: 'support',
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
  ];
  await permissions.insertMany(permDocs);

  // 2. Legacy roles: global `name_1` unique index, NO `scopeType` or `scopeId`
  const roles = db.collection('roles');
  await roles.createIndex({ name: 1 }, { unique: true, name: 'name_1' });
  const roleDefinitions = [
    {
      _id: new ObjectId(LEGACY_FIXTURE_IDS.roles.super_admin),
      name: 'super_admin',
      displayName: 'Super Admin',
      description: 'Full legacy administrative access',
      permissions: permDocs.map((p) => p._id),
      isSystem: true,
      priority: 100,
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
    {
      _id: new ObjectId(LEGACY_FIXTURE_IDS.roles.admin),
      name: 'admin',
      displayName: 'Administrator',
      description: 'General operator admin',
      permissions: [permDocs[0]._id, permDocs[1]._id],
      isSystem: true,
      priority: 80,
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
    {
      _id: new ObjectId(LEGACY_FIXTURE_IDS.roles.finance),
      name: 'finance',
      displayName: 'Finance Manager',
      description: 'Deposits and withdrawals',
      permissions: [permDocs[1]._id],
      isSystem: true,
      priority: 60,
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
    {
      _id: new ObjectId(LEGACY_FIXTURE_IDS.roles.support),
      name: 'support',
      displayName: 'Customer Support',
      description: 'Tickets and player queries',
      permissions: [permDocs[0]._id, permDocs[2]._id],
      isSystem: true,
      priority: 40,
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
    {
      _id: new ObjectId(LEGACY_FIXTURE_IDS.roles.casino_manager),
      name: 'casino_manager',
      displayName: 'Casino Manager',
      description: 'Casino games and promotions',
      permissions: [permDocs[0]._id],
      isSystem: true,
      priority: 50,
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
    {
      _id: new ObjectId(LEGACY_FIXTURE_IDS.roles.content_manager),
      name: 'content_manager',
      displayName: 'Content Manager',
      description: 'Static pages and banners',
      permissions: [],
      isSystem: true,
      priority: 30,
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
  ];
  await roles.insertMany(roleDefinitions);

  // 3. Legacy users: global unique indexes, NO `tenantId` or `staffMigratedAt`
  const users = db.collection('users');
  await users.createIndex({ username: 1 }, { unique: true, name: 'username_1' });
  await users.createIndex({ email: 1 }, { unique: true, name: 'email_1' });
  await users.createIndex({ walletAddress: 1 }, { unique: true, sparse: true, name: 'walletAddress_1' });
  await users.createIndex(
    { phone: 1 },
    { unique: true, partialFilterExpression: { phone: { $type: 'string' } }, name: 'phone_1' },
  );
  await users.createIndex({ googleId: 1 }, { unique: true, sparse: true, name: 'googleId_1' });
  await users.createIndex({ telegramId: 1 }, { unique: true, sparse: true, name: 'telegramId_1' });
  await users.createIndex({ palaceUserCode: 1 }, { sparse: true, name: 'palaceUserCode_1' });
  await users.createIndex({ isSeed: 1 }, { name: 'isSeed_1' });
  await users.createIndex({ lastLoginAt: -1 }, { name: 'lastLoginAt_-1' });

  const superAdminId = new ObjectId(LEGACY_FIXTURE_IDS.users.superAdmin);
  const supportAdminId = new ObjectId(LEGACY_FIXTURE_IDS.users.supportAdmin);
  const player1Id = new ObjectId(LEGACY_FIXTURE_IDS.users.player1);
  const player2Id = new ObjectId(LEGACY_FIXTURE_IDS.users.player2);
  const seed1Id = new ObjectId(LEGACY_FIXTURE_IDS.users.seed1);
  const seed2Id = new ObjectId(LEGACY_FIXTURE_IDS.users.seed2);

  await users.insertMany([
    {
      _id: superAdminId,
      username: LEGACY_FIXTURE_CREDENTIALS.superAdminUsername,
      email: LEGACY_FIXTURE_CREDENTIALS.superAdminEmail,
      password: hashes.superAdmin,
      role: 'admin',
      roles: [new ObjectId(LEGACY_FIXTURE_IDS.roles.super_admin)],
      isDemoAdmin: false,
      isSeed: false,
      isBot: false,
      balance: 0,
      bonusBalance: 0,
      isActive: true,
      tokenVersion: 0,
      twoFactorEnabled: false,
      twoFactorSecret: null,
      twoFactorBackupCodes: null,
      phone: null,
      createdAt: earlierDate,
      updatedAt: baseDate,
    },
    {
      _id: supportAdminId,
      username: LEGACY_FIXTURE_CREDENTIALS.supportAdminUsername,
      email: LEGACY_FIXTURE_CREDENTIALS.supportAdminEmail,
      password: hashes.supportAdmin,
      role: 'admin',
      roles: [new ObjectId(LEGACY_FIXTURE_IDS.roles.support)],
      isDemoAdmin: false,
      isSeed: false,
      isBot: false,
      balance: 0,
      bonusBalance: 0,
      isActive: true,
      tokenVersion: 0,
      twoFactorEnabled: false,
      twoFactorSecret: null,
      twoFactorBackupCodes: null,
      phone: null,
      createdAt: earlierDate,
      updatedAt: baseDate,
    },
    {
      _id: player1Id,
      username: LEGACY_FIXTURE_CREDENTIALS.player1Username,
      email: LEGACY_FIXTURE_CREDENTIALS.player1Email,
      password: hashes.player1,
      role: 'user',
      roles: [],
      isSeed: false,
      isBot: false,
      balance: 1250.5,
      bonusBalance: 0,
      isActive: true,
      kycVerified: true,
      kycStatus: 'approved',
      palaceUserCode: 'puc_legacy_p1',
      phone: 'legacy-phone-0001',
      walletAddress: '0x0000cafe00000000000000000000000000000001',
      tokenVersion: 2,
      lastLoginAt: baseDate,
      createdAt: earlierDate,
      updatedAt: baseDate,
    },
    {
      _id: player2Id,
      username: LEGACY_FIXTURE_CREDENTIALS.player2Username,
      email: LEGACY_FIXTURE_CREDENTIALS.player2Email,
      password: hashes.player2,
      role: 'user',
      roles: [],
      isSeed: false,
      isBot: false,
      balance: 420,
      bonusBalance: 50,
      isActive: true,
      kycVerified: false,
      kycStatus: 'not_started',
      palaceUserCode: null,
      phone: null,
      tokenVersion: 0,
      lastLoginAt: baseDate,
      createdAt: earlierDate,
      updatedAt: baseDate,
    },
    {
      _id: seed1Id,
      username: 'seed_wolf_1001',
      email: 'seed.wolf.1001@seed.example.com',
      password: hashes.seed,
      role: 'user',
      roles: [],
      isSeed: true,
      isBot: false,
      balance: 0,
      bonusBalance: 0,
      isActive: true,
      phone: null,
      tokenVersion: 1,
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
    {
      _id: seed2Id,
      username: 'seed_hawk_1002',
      email: 'seed.hawk.1002@seed.example.com',
      password: hashes.seed,
      role: 'user',
      roles: [],
      isSeed: true,
      isBot: false,
      balance: 0,
      bonusBalance: 0,
      isActive: true,
      phone: null,
      tokenVersion: 1,
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
  ]);

  // 4. Legacy default Brand (no `tenantId`; G1 backfills its domain into `domains`)
  const brands = db.collection('brands');
  await brands.createIndex({ slug: 1 }, { unique: true, name: 'slug_1' });
  await brands.createIndex({ isDefault: 1 }, { name: 'isDefault_1' });
  await brands.insertOne({
    _id: new ObjectId(LEGACY_FIXTURE_IDS.brand),
    name: 'Legacy Default Brand',
    slug: 'legacy-default',
    description: 'Pre-tenancy default operator brand',
    domains: [
      { domain: 'play.legacy.example.com', isPrimary: true, isVerified: true },
      { domain: 'alt.legacy.example.com', isPrimary: false, isVerified: false },
      { domain: 'https://Ops.Legacy.example.com:8443/', isPrimary: false, isVerified: false },
    ],
    isActive: true,
    isDefault: true,
    currencies: ['TRY'],
    modules: [
      { name: 'sportsbook', isEnabled: true },
      { name: 'casino', isEnabled: true },
    ],
    contact: {
      email: 'support@legacy.example.com',
      phone: null,
      address: 'Example Boulevard 10',
    },
    createdAt: earlierDate,
    updatedAt: baseDate,
  });

  // 5. Legacy sportsbook event (catalog model)
  const eventId = new ObjectId(LEGACY_FIXTURE_IDS.event);
  const events = db.collection('events');
  await events.createIndex({ externalId: 1 }, { unique: true, sparse: true, name: 'externalId_1' });
  await events.insertOne({
    _id: eventId,
    externalId: 'ext_match_2026_10_01',
    sport: 'football',
    league: 'Example Premier League',
    homeTeam: 'North City FC',
    awayTeam: 'South United',
    startTime: new Date('2026-10-20T18:00:00.000Z'),
    status: 'upcoming',
    markets: [],
    createdAt: earlierDate,
    updatedAt: baseDate,
  });

  // 6. Legacy transactions + model-less `transactions_dedupe_archive` (without `tenantId`)
  const transactions = db.collection('transactions');
  await transactions.createIndex(
    { idempotencyKey: 1 },
    { unique: true, sparse: true, name: 'idempotencyKey_1' },
  );
  await transactions.createIndex({ userId: 1, createdAt: -1 }, { name: 'userId_1_createdAt_-1' });
  await transactions.createIndex({ createdAt: -1 }, { name: 'createdAt_-1' });
  await transactions.insertMany([
    {
      _id: new ObjectId('670f50000000000000000001'),
      userId: player1Id,
      type: 'deposit',
      amount: 1500,
      balanceBefore: 0,
      balanceAfter: 1500,
      status: 'completed',
      note: 'Initial bank deposit',
      idempotencyKey: 'legacy_tx_dep_1',
      currency: 'TRY',
      source: 'player',
      walletId: 'main',
      isSeed: false,
      createdAt: earlierDate,
      updatedAt: earlierDate,
    },
    {
      _id: new ObjectId('670f50000000000000000002'),
      userId: player1Id,
      type: 'bet',
      amount: 100,
      balanceBefore: 1500,
      balanceAfter: 1400,
      status: 'completed',
      note: '',
      idempotencyKey: 'legacy_tx_bet_1',
      currency: 'TRY',
      source: 'system',
      walletId: 'main',
      isSeed: false,
      createdAt: baseDate,
      updatedAt: baseDate,
    },
    {
      _id: new ObjectId('670f50000000000000000003'),
      userId: player2Id,
      type: 'deposit',
      amount: 420,
      balanceBefore: 0,
      balanceAfter: 420,
      status: 'completed',
      note: '',
      idempotencyKey: 'legacy_tx_dep_2',
      currency: 'TRY',
      source: 'player',
      walletId: 'main',
      isSeed: false,
      createdAt: baseDate,
      updatedAt: baseDate,
    },
  ]);

  await db.collection('transactions_dedupe_archive').insertOne({
    _id: new ObjectId('670f51000000000000000001'),
    userId: player1Id,
    type: 'deposit',
    amount: 1500,
    archivedReason: 'duplicate_legacy_row',
    createdAt: earlierDate,
  });

  // 7. Legacy sportsbook bets (without `tenantId`)
  const bets = db.collection('bets');
  await bets.createIndex({ userId: 1, createdAt: -1 }, { name: 'userId_1_createdAt_-1' });
  await bets.createIndex({ status: 1 }, { name: 'status_1' });
  await bets.createIndex({ createdAt: -1 }, { name: 'createdAt_-1' });
  await bets.insertMany([
    {
      _id: new ObjectId('670f60000000000000000001'),
      userId: player1Id,
      selections: [
        {
          eventId,
          marketType: '1X2',
          oddId: 'home',
          oddLabel: '1',
          oddValue: 1.85,
          eventLabel: 'North City FC vs South United',
          outcome: 'pending',
        },
      ],
      type: 'single',
      stake: 100,
      totalOdds: 1.85,
      potentialWin: 185,
      currency: 'TRY',
      status: 'pending',
      isSeed: false,
      createdAt: baseDate,
      updatedAt: baseDate,
    },
    {
      _id: new ObjectId('670f60000000000000000002'),
      userId: player2Id,
      selections: [
        {
          eventId,
          marketType: '1X2',
          oddId: 'draw',
          oddLabel: 'X',
          oddValue: 3.4,
          eventLabel: 'North City FC vs South United',
          outcome: 'lost',
        },
      ],
      type: 'single',
      stake: 50,
      totalOdds: 3.4,
      potentialWin: 170,
      currency: 'TRY',
      status: 'lost',
      settledAt: baseDate,
      isSeed: false,
      createdAt: earlierDate,
      updatedAt: baseDate,
    },
  ]);

  // 8. Legacy casino rounds (including in-house rounds without `tenantId`),
  //    in-house play sessions and callback receipts
  const casinoRounds = db.collection('casinorounds');
  await casinoRounds.createIndex({ userId: 1, createdAt: -1 }, { name: 'userId_1_createdAt_-1' });
  await casinoRounds.createIndex({ gameId: 1, createdAt: -1 }, { name: 'gameId_1_createdAt_-1' });
  await casinoRounds.createIndex({ createdAt: -1 }, { name: 'createdAt_-1' });
  await casinoRounds.insertMany([
    {
      _id: new ObjectId('670f70000000000000000001'),
      userId: player1Id,
      gameId: 'inhouse-crash',
      gameTitle: 'Crash',
      provider: 'inhouse',
      bet: 100,
      payout: 0,
      net: -100,
      balanceBefore: 1400,
      balanceAfter: 1300,
      currency: 'TRY',
      palaceUserCode: null,
      note: '',
      isSeed: false,
      createdAt: baseDate,
    },
    {
      _id: new ObjectId('670f70000000000000000002'),
      userId: player1Id,
      gameId: 'inhouse-mines',
      gameTitle: 'Mines',
      provider: 'inhouse',
      bet: 50,
      payout: 98,
      net: 48,
      balanceBefore: 1300,
      balanceAfter: 1348,
      currency: 'TRY',
      palaceUserCode: null,
      note: '',
      isSeed: false,
      createdAt: baseDate,
    },
    {
      _id: new ObjectId('670f70000000000000000003'),
      userId: player2Id,
      gameId: 'inhouse-coinflip',
      gameTitle: 'Coin Flip',
      provider: 'inhouse',
      bet: 25,
      payout: 49,
      net: 24,
      balanceBefore: 396,
      balanceAfter: 420,
      currency: 'TRY',
      palaceUserCode: null,
      note: '',
      isSeed: false,
      createdAt: baseDate,
    },
    {
      _id: new ObjectId('670f70000000000000000004'),
      userId: player1Id,
      gameId: 'slot-classic-fruits',
      gameTitle: 'Classic Fruits',
      provider: 'igames',
      bet: 97.5,
      payout: 0,
      net: -97.5,
      balanceBefore: 1348,
      balanceAfter: 1250.5,
      currency: 'TRY',
      palaceUserCode: 'puc_legacy_p1',
      note: '',
      isSeed: false,
      createdAt: baseDate,
    },
  ]);

  const inhouseSessions = db.collection('inhouseplaysessions');
  await inhouseSessions.createIndex(
    { userId: 1, status: 1, startedAt: -1 },
    { name: 'userId_1_status_1_startedAt_-1' },
  );
  await inhouseSessions.insertOne({
    _id: new ObjectId('670f71000000000000000001'),
    userId: player1Id,
    gameId: 'inhouse-crash',
    status: 'closed',
    startedAt: earlierDate,
    lastActivityAt: baseDate,
    closedAt: baseDate,
    closeReason: 'player_closed',
    rounds: 2,
    totalBet: 150,
    currency: 'TRY',
    createdAt: earlierDate,
    updatedAt: baseDate,
  });

  const receipts = db.collection('inhousecallbackreceipts');
  await receipts.createIndex({ txnId: 1 }, { unique: true, name: 'txnId_1' });
  await receipts.insertOne({
    _id: new ObjectId('670f72000000000000000001'),
    txnId: 'ih_legacy_txn_0001',
    direction: 'debit',
    operatorGameId: 'crash',
    externalPlayerId: String(player1Id),
    approved: true,
    responsePayload: { balance: 1300, currency: 'TRY' },
    createdAt: baseDate,
    updatedAt: baseDate,
  });

  // 9. Legacy settings: global `key_1` unique index, NO `scope`, `tenantId`, or `brandId`
  const settings = db.collection('settings');
  await settings.createIndex({ key: 1 }, { unique: true, name: 'key_1' });
  await settings.insertMany([
    {
      _id: new ObjectId('670f80000000000000000001'),
      key: 'site.name',
      value: 'Legacy Example Bet',
      updatedBy: superAdminId,
      createdAt: earlierDate,
      updatedAt: baseDate,
    },
    {
      _id: new ObjectId('670f80000000000000000002'),
      key: 'deposit.minAmount',
      value: '50',
      updatedBy: superAdminId,
      createdAt: earlierDate,
      updatedAt: baseDate,
    },
    {
      _id: new ObjectId('670f80000000000000000003'),
      key: 'withdrawal.minAmount',
      value: '100',
      updatedBy: superAdminId,
      createdAt: earlierDate,
      updatedAt: baseDate,
    },
    {
      _id: new ObjectId('670f80000000000000000004'),
      key: 'turnstile.siteKey',
      value: '1x00000000000000000000AA',
      updatedBy: superAdminId,
      createdAt: earlierDate,
      updatedAt: baseDate,
    },
    {
      _id: new ObjectId('670f80000000000000000005'),
      key: 'alert.highWithdrawalThreshold',
      value: '25000',
      updatedBy: superAdminId,
      createdAt: earlierDate,
      updatedAt: baseDate,
    },
    {
      _id: new ObjectId('670f80000000000000000006'),
      key: 'demoData.live.config',
      value: '{"enabled":false}',
      updatedBy: superAdminId,
      createdAt: earlierDate,
      updatedAt: baseDate,
    },
  ]);

  // 10. Legacy audit collections: the `createdAt` TTL index built with the old fixed 365 days.
  const legacyAuditTtl = 365 * 24 * 60 * 60;
  const auditlogs = db.collection('auditlogs');
  await auditlogs.createIndex({ createdAt: -1 }, { expireAfterSeconds: legacyAuditTtl, name: 'createdAt_-1' });
  await auditlogs.insertOne({
    _id: new ObjectId('670f90000000000000000001'),
    actorId: superAdminId, actorType: 'admin', actorUsername: LEGACY_FIXTURE_CREDENTIALS.superAdminUsername,
    action: 'setting.update', category: 'system', targetType: 'setting', targetId: 'site.name',
    success: true, metadata: {}, createdAt: baseDate,
  });
  const adminactions = db.collection('adminactions');
  await adminactions.createIndex({ createdAt: -1 }, { expireAfterSeconds: legacyAuditTtl, name: 'createdAt_-1' });
  await adminactions.insertOne({
    _id: new ObjectId('670f90000000000000000002'),
    actorId: superAdminId, action: 'setting.update', resource: 'setting', resourceId: 'site.name',
    success: true, note: '', createdAt: baseDate,
  });

  return {
    ids: LEGACY_FIXTURE_IDS,
    credentials: LEGACY_FIXTURE_CREDENTIALS,
    seedInitialHash: hashes.seed,
  };
}

export const seedLegacyBet2026_10 = buildLegacyFixture;
export default buildLegacyFixture;

/**
 * Drop `targetUri` and populate it with L1 (`legacyBet2026_10`).
 * @param {string} targetUri
 * @param {{ env?: Record<string, string|undefined> }} [options]
 */
export async function seedLegacyBet2026_10ToUri(targetUri, { env = process.env } = {}) {
  await assertSafeTestUri(targetUri, env);
  const client = new MongoClient(targetUri);
  await client.connect();
  try {
    const db = client.db(dbNameOf(targetUri));
    await db.dropDatabase();
    return await buildLegacyFixture(db);
  } finally {
    await client.close();
  }
}

async function main() {
  const targetUri = process.argv[2];
  if (!targetUri) {
    console.error('Usage: node scripts/upgrade-harness/fixtures/legacyBet2026_10.mjs <targetUri>');
    process.exit(2);
  }
  try {
    await seedLegacyBet2026_10ToUri(targetUri);
    console.log(`[upgrade-harness] seeded synthetic fixture legacyBet2026_10 into ${dbNameOf(targetUri)}`);
  } catch (err) {
    console.error(`[upgrade-harness] fixture seed failed: ${err?.message || err}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
