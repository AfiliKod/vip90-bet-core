import mongoose from 'mongoose';
import { defineTenantModel } from '../tenancy/models.js';
import { registerTenantIndexes } from '../tenancy/indexRegistry.js';
import { DEFAULT_PRIZE_PERCENTS } from '../services/tournaments/engine.js';

/**
 * A leaderboard tournament whose prize pool grows with every entry.
 * Rules: docs/superpowers/specs/2026-12-05-tournaments-design.md.
 */
const schema = new mongoose.Schema({
  tenantId:    { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: false, index: true, immutable: true },
  title:       { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, default: '', maxlength: 2000 },
  imageUrl:    { type: String, default: '' },
  scope:       { type: String, enum: ['casino', 'sports', 'all'], required: true },
  scoring:     { type: String, enum: ['wager', 'wins', 'odds'], required: true },
  currency:    { type: String, required: true, uppercase: true, trim: true },
  startsAt:    { type: Date, required: true },
  endsAt:      { type: Date, required: true },
  status:      { type: String, enum: ['draft', 'published', 'finished', 'settled', 'cancelled'], default: 'draft', index: true },

  entryFee:            { type: Number, default: 0, min: 0 },
  poolContributionPct: { type: Number, default: 80, min: 0, max: 100 },
  poolPerEntry:        { type: Number, default: 0, min: 0 },
  guaranteedPool:      { type: Number, default: 0, min: 0 },
  maxPool:             { type: Number, default: 0, min: 0 },   // 0 = no cap
  maxParticipants:     { type: Number, default: 0, min: 0 },   // 0 = unlimited
  minBet:              { type: Number, default: 0, min: 0 },
  minOdds:             { type: Number, default: 1, min: 1 },
  prizePercents:       { type: [Number], default: () => [...DEFAULT_PRIZE_PERCENTS] },

  // Demo tournaments: seed players, no ledger, settled automatically (spec §7).
  isDemo:          { type: Boolean, default: false, index: true },
  demoTemplate:    { type: String, default: null },

  // Cached by the job / join so lists render without aggregation.
  participantCount: { type: Number, default: 0 },
  prizePool:        { type: Number, default: 0 },
  scoresUpdatedAt:  { type: Date, default: null },

  finishedAt:  { type: Date, default: null },
  settledAt:   { type: Date, default: null },
  settledBy:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  cancelledAt: { type: Date, default: null },
  cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  createdBy:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

schema.index({ status: 1, endsAt: 1 });
schema.index({ startsAt: -1 });

registerTenantIndexes('Tournament', [
  { keys: { tenantId: 1, status: 1, endsAt: 1 }, options: { name: 'tenant_status_endsAt' } },
  { keys: { tenantId: 1, startsAt: -1 }, options: { name: 'tenant_startsAt' } },
]);

export default defineTenantModel('Tournament', schema);
