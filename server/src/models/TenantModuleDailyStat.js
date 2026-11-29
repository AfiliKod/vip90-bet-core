import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Daily figures an installed product module reports for a tenant through its manifest
 * `financeSources` hook (docs/product/13-product-module-api.md). Platform/partner collection like
 * `TenantDailyStat`: never tenantScoped, written only by the aggregation (services/tenantDailyStat.js).
 *
 * It is kept apart from `TenantDailyStat` on purpose: that collection holds the custodial totals
 * CORE computes from its own ledger. A module row is keyed by its `source`
 * (`<moduleKey>:<sourceKey>`), so recomputing a day replaces that source's rows and can never add
 * module figures to the custodial ones. The money columns reuse `TenantDailyStat`'s names and units
 * (major units of `currency`). Finance consumers (NGR, revenue share, billing, reports, partner
 * metrics) read both through one merge, `services/financeDailyRows.js`, which maps `currency` to a
 * reporting currency and keeps `feeRevenue` out of GGR.
 */
const tenantModuleDailyStatSchema = new mongoose.Schema({
  tenantId: { type: ObjectId, ref: 'Tenant', required: true, index: true },
  source: { type: String, required: true }, // <moduleKey>:<sourceKey>
  product: { type: String, required: true }, // the module key
  date: { type: String, required: true }, // YYYY-MM-DD (UTC)
  currency: { type: String, required: true },
  casinoTurnover: { type: Number, default: 0 },
  casinoGgr: { type: Number, default: 0 },
  sportsTurnover: { type: Number, default: 0 },
  sportsGgrRealized: { type: Number, default: 0 },
  bonusCost: { type: Number, default: 0 },
  providerFees: { type: Number, default: 0 },
  // Operator income outside GGR (for example relay or service fees). Never part of GGR.
  feeRevenue: { type: Number, default: 0 },
  feeRevenueCount: { type: Number, default: 0 },
  rounds: { type: Number, default: 0 },
  activePlayers: { type: Number, default: 0 },
  computedAt: { type: Date, default: Date.now },
}, { timestamps: true });

tenantModuleDailyStatSchema.index(
  { tenantId: 1, source: 1, date: 1, currency: 1 },
  { unique: true },
);

export default mongoose.model('TenantModuleDailyStat', tenantModuleDailyStatSchema);
