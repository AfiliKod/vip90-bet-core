import mongoose from 'mongoose';
import { defineTenantModel } from '../tenancy/models.js';
import { registerTenantIndexes } from '../tenancy/indexRegistry.js';
import { getTenancyMode } from '../config/tenancy.js';

// Single mode keeps the global unique; multi mode relies on the tenant compound below
// (migration tenancy-008-seed-unique-per-tenant drops the old index).
const globalUnique = getTenancyMode() === 'single' ? { unique: true } : {};

const schema = new mongoose.Schema({
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: false, index: true, immutable: true },
  level: { type: Number, required: true, ...globalUnique, min: 1 },
  name: { type: String, required: true },           // e.g. 'Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond'
  xpRequired: { type: Number, required: true, min: 0 }, // XP needed to reach this level
  cashbackPercent: { type: Number, default: 0, min: 0, max: 100 }, // cashback % for this level
  rewardAmount: { type: Number, default: 0, min: 0 }, // one-time reward when reaching this level
  rewardType: { type: String, enum: ['balance', 'bonus'], default: 'balance' }, // reward type
  benefits: { type: [String], default: [] },        // additional benefits description
  color: { type: String, default: '#6b7280' },      // UI color for this level
  icon: { type: String, default: '★' },             // UI icon for this level
  isActive: { type: Boolean, default: true },
}, { timestamps: true });

schema.index({ xpRequired: 1 });

registerTenantIndexes('VipLevel', [
  { keys: { tenantId: 1, level: 1 }, options: { unique: true, name: 'tenant_level_uniq' } },
  { keys: { tenantId: 1, xpRequired: 1 }, options: { name: 'tenant_xpRequired' } },
]);

export default defineTenantModel('VipLevel', schema);
