import mongoose from 'mongoose';
import { defineTenantModel } from '../tenancy/models.js';
import { registerTenantIndexes } from '../tenancy/indexRegistry.js';

/** One player's participation in a tournament (one per player and tournament). */
const schema = new mongoose.Schema({
  tenantId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: false, index: true, immutable: true },
  tournamentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tournament', required: true },
  userId:       { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  username:     { type: String, default: '' },     // snapshot for the leaderboard
  joinedAt:     { type: Date, default: Date.now },
  isDemo:       { type: Boolean, default: false }, // a seed player assigned in demo mode
  entryFeePaid: { type: Number, default: 0 },      // 0 for free and demo entries
  score:        { type: Number, default: 0 },
  rank:         { type: Number, default: null },
  prize:        { type: Number, default: 0 },
  prizeStatus:  { type: String, enum: ['none', 'pending', 'paid', 'demo'], default: 'none' },
  paidAt:       { type: Date, default: null },
  refundedAt:   { type: Date, default: null },
}, { timestamps: true });

schema.index({ tournamentId: 1, userId: 1 }, { unique: true });
schema.index({ tournamentId: 1, score: -1 });
schema.index({ userId: 1, createdAt: -1 });

registerTenantIndexes('TournamentEntry', [
  { keys: { tenantId: 1, tournamentId: 1, userId: 1 }, options: { unique: true, name: 'tenant_tournamentId_userId_uniq' } },
  { keys: { tenantId: 1, tournamentId: 1, score: -1 }, options: { name: 'tenant_tournamentId_score' } },
  { keys: { tenantId: 1, userId: 1, createdAt: -1 }, options: { name: 'tenant_userId_createdAt' } },
]);

export default defineTenantModel('TournamentEntry', schema);
