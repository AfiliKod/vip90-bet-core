import mongoose from 'mongoose';
import { defineTenantModel } from '../tenancy/models.js';
import { registerTenantIndexes } from '../tenancy/indexRegistry.js';
import { DEFAULT_CURRENCY_CODE } from '../currency/registry.js';

const schema = new mongoose.Schema({
  tenantId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: false, index: true, immutable: true },
  userId:       { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  txHash:       { type: String, required: true, unique: true },
  fromAddress:  { type: String, default: '' },
  toAddress:    { type: String, required: true },
  usdtAmount:   { type: Number, required: true },   // 6 decimal USDT
  creditedTRY:  { type: Number, required: true },   // balance'a eklenen miktar
  currency:     { type: String, default: DEFAULT_CURRENCY_CODE, uppercase: true, trim: true },
  status:       { type: String, enum: ['confirmed', 'credited', 'pending_approval', 'rejected', 'screening_held', 'returned'], default: 'confirmed' },
  // screening_held: the source wallet was screened out (compliance/screening/); recorded, not credited until
  // staff release it (-> credited) or return it (-> returned, never credited). services/cryptoScreeningHold.js.
  screeningReview: {
    type: new mongoose.Schema({
      decision:      { type: String, enum: ['released', 'returned'], required: true },
      reason:        { type: String, default: '' },
      by:            { type: mongoose.Schema.Types.ObjectId, default: null },
      at:            { type: Date, required: true },
      transactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Transaction', default: null },
    }, { _id: false }),
    default: undefined,
  },
  creditedAt:   { type: Date, default: null },
  isSeed:       { type: Boolean, default: false, index: true },
}, { timestamps: true });

// Indexes (Phase E1)
schema.index({ userId: 1, createdAt: -1 });
schema.index({ toAddress: 1, status: 1 });
schema.index({ status: 1 });

registerTenantIndexes('CryptoDeposit', [
  { keys: { tenantId: 1, userId: 1, createdAt: -1 }, options: { name: 'tenant_userId_createdAt' } },
  { keys: { tenantId: 1, toAddress: 1, status: 1 }, options: { name: 'tenant_toAddress_status' } },
  { keys: { tenantId: 1, status: 1 }, options: { name: 'tenant_status' } },
]);

export default defineTenantModel('CryptoDeposit', schema);
