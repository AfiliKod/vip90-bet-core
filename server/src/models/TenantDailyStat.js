import mongoose from 'mongoose';
import { DEFAULT_CURRENCY_CODE } from '../currency/registry.js';

const { ObjectId } = mongoose.Schema.Types;

// Platform/partner collection (spec §2.1, §4.3.6): never tenantScoped; written only by the aggregation job.
const tenantDailyStatSchema = new mongoose.Schema({
  tenantId: { type: ObjectId, ref: 'Tenant', required: true, index: true },
  brandId: { type: ObjectId, ref: 'Brand', default: null },
  date: { type: String, required: true }, // YYYY-MM-DD
  currency: { type: String, required: true, default: DEFAULT_CURRENCY_CODE },
  casinoTurnover: { type: Number, default: 0 },
  casinoGgr: { type: Number, default: 0 },
  sportsTurnover: { type: Number, default: 0 },
  sportsGgrRealized: { type: Number, default: 0 },
  // Net reward cost (services/tenantDailyStat.js rewardFigures): bonusGranted + tournamentPrizes
  // − bonusForfeited − (tournamentEntryFees − tournamentRefunds). May be negative on a day of entry fees.
  bonusCost: { type: Number, default: 0 },
  // Its parts (absolute sums of the ledger rows of each kind, plus rewardPayouts of the same kind).
  bonusGranted: { type: Number, default: 0 },
  bonusForfeited: { type: Number, default: 0 },
  tournamentPrizes: { type: Number, default: 0 },
  tournamentEntryFees: { type: Number, default: 0 },
  tournamentRefunds: { type: Number, default: 0 },
  // Rewards handed to a product module's rewardPayout hook (noncustodial tenants), included above.
  rewardPayouts: { type: Number, default: 0 },
  // Chargebacks are verified PSP chargeback ledger rows. External provider
  // invoices are still not tracked in core.
  chargebacks: { type: Number, default: 0 },
  chargebackCount: { type: Number, default: 0 },
  providerFees: { type: Number, default: 0 },
  providerFeesByProvider: { type: Map, of: Number, default: () => ({}) },
  deposits: { type: Number, default: 0 },
  withdrawals: { type: Number, default: 0 },
  activePlayers: { type: Number, default: 0 },
  newPlayers: { type: Number, default: 0 },
  depositors: { type: Number, default: 0 },
  ftd: { type: Number, default: 0 },
  computedAt: { type: Date, default: Date.now },
}, { timestamps: true });

tenantDailyStatSchema.index(
  { tenantId: 1, brandId: 1, date: 1, currency: 1 },
  { unique: true }
);

export default mongoose.model('TenantDailyStat', tenantDailyStatSchema);
