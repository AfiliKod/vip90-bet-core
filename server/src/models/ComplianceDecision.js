import mongoose from 'mongoose';
import { defineTenantModel } from '../tenancy/models.js';
import { registerTenantIndexes } from '../tenancy/indexRegistry.js';
import { COMPLIANCE_ACTIONS } from '../compliance/rules.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Append-only compliance decision log (T2.3, ADR D6, acceptance row N2).
 * Tenant-owned. One row per evaluation, with the policy version of every level
 * that produced it. No PII: the subject is an id; no country, birth date,
 * amount or document data is stored.
 */
const schema = new mongoose.Schema({
  tenantId: { type: ObjectId, ref: 'Tenant', required: false, index: true, immutable: true },
  action: { type: String, enum: COMPLIANCE_ACTIONS, required: true },
  allowed: { type: Boolean, required: true },
  reasons: {
    type: [{ _id: false, code: { type: String, required: true }, rule: { type: String, required: true } }],
    default: () => [],
  },
  policyVersions: {
    platform: { type: Number, default: 0 },
    jurisdiction: {
      type: [{ _id: false, id: { type: ObjectId, ref: 'Jurisdiction' }, code: String, version: { type: Number, default: null } }],
      default: () => [],
    },
    operator: { type: Number, default: null },
  },
  subjectType: { type: String, enum: ['player', 'none'], default: 'player' },
  subjectId: { type: ObjectId, default: null },
  // Enforcement point that asked, e.g. 'auth.register', 'bank.deposit'.
  source: { type: String, default: null, maxlength: 80 },
}, { timestamps: { createdAt: true, updatedAt: false } });

// New collection: declared on the schema so autoIndex builds them on every
// install; registered too so the tenancy index builder and lint see them.
schema.index({ tenantId: 1, createdAt: -1 }, { name: 'tenant_createdAt' });
schema.index({ tenantId: 1, subjectId: 1, createdAt: -1 }, { name: 'tenant_subjectId_createdAt' });
schema.index({ tenantId: 1, action: 1, allowed: 1, createdAt: -1 }, { name: 'tenant_action_allowed_createdAt' });

registerTenantIndexes('ComplianceDecision', [
  { keys: { tenantId: 1, createdAt: -1 }, options: { name: 'tenant_createdAt' } },
  { keys: { tenantId: 1, subjectId: 1, createdAt: -1 }, options: { name: 'tenant_subjectId_createdAt' } },
  { keys: { tenantId: 1, action: 1, allowed: 1, createdAt: -1 }, options: { name: 'tenant_action_allowed_createdAt' } },
]);

const APPEND_ONLY_OPS = [
  'updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace',
  'deleteOne', 'deleteMany', 'findOneAndDelete',
];
for (const op of APPEND_ONLY_OPS) {
  schema.pre(op, function appendOnly() {
    throw new Error('ComplianceDecision is append-only');
  });
}
schema.pre('save', function appendOnlySave() {
  if (!this.isNew) throw new Error('ComplianceDecision is append-only');
});

export default defineTenantModel('ComplianceDecision', schema);
