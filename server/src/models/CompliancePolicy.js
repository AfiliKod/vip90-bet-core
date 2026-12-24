import mongoose from 'mongoose';
import {
  POLICY_LEVELS, KYC_ACTIONS, GEO_BLOCK_MODES, GEO_UNKNOWN_ACTIONS, WALLET_SCREENING_MODES, WALLET_SCREENING_TRON_MODES,
} from '../compliance/rules.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Versioned compliance policy (T2.3, ADR D6). Platform model: never apply the
 * `tenantScoped` plugin. Append-only: every change inserts a new document with
 * `version` + 1 for the same `scopeKey`; the highest version is current, older
 * versions stay so a logged decision can be traced to the exact rules.
 *
 * scopeKey: 'platform' | 'jurisdiction:<jurisdictionId>' | 'operator:<tenantId>'
 */
const rulesSchema = new mongoose.Schema({
  blockedCountries: { type: [String], default: undefined },
  minimumAge: { type: Number, default: null, min: 0, max: 99 },
  kycRequiredFor: { type: [{ type: String, enum: KYC_ACTIONS }], default: undefined },
  // Missing = unrestricted at this level.
  allowedCurrencies: { type: [String], default: undefined },
  blockedProducts: { type: [String], default: undefined },
  depositLimits: {
    daily: { type: Number, default: null, min: 0 },
    weekly: { type: Number, default: null, min: 0 },
    monthly: { type: Number, default: null, min: 0 },
  },
  selfExclusionRequired: { type: Boolean, default: null },
  // Geo-block (compliance/geo/): the countries are `blockedCountries` above. Missing = no opinion.
  geoBlock: {
    type: new mongoose.Schema({
      mode: { type: String, enum: [...GEO_BLOCK_MODES, null], default: null },
      blockedRegions: { type: [String], default: undefined },
      unknownCountry: { type: String, enum: [...GEO_UNKNOWN_ACTIONS, null], default: null },
      unknownRegion: { type: String, enum: [...GEO_UNKNOWN_ACTIONS, null], default: null },
    }, { _id: false }),
    default: undefined,
  },
  // Wallet screening (compliance/screening/): off | report | enforce. Missing = no opinion.
  // `tron`: monitor | enforce, a TRON address whose provider cannot screen TRON (compliance/rules.js).
  walletScreening: {
    type: new mongoose.Schema({
      mode: { type: String, enum: [...WALLET_SCREENING_MODES, null], default: null },
      tron: { type: String, enum: [...WALLET_SCREENING_TRON_MODES, null], default: null },
    }, { _id: false }),
    default: undefined,
  },
}, { _id: false });

const schema = new mongoose.Schema({
  scopeKey: { type: String, required: true, immutable: true },
  level: { type: String, enum: POLICY_LEVELS, required: true, immutable: true },
  jurisdictionId: { type: ObjectId, ref: 'Jurisdiction', default: null, immutable: true },
  tenantId: { type: ObjectId, ref: 'Tenant', default: null, immutable: true },
  version: { type: Number, required: true, min: 1, immutable: true },
  rules: { type: rulesSchema, default: () => ({}) },
  note: { type: String, default: '', maxlength: 2000 },
  // 'seed' (shipped policy data), 'platform' or 'tenant' staff, 'system'.
  createdVia: { type: String, enum: ['seed', 'platform', 'tenant', 'system'], default: 'system' },
  createdBy: { type: ObjectId, default: null },
}, { timestamps: { createdAt: true, updatedAt: false } });

// One document per scope and version; the version race between two writers
// ends in a duplicate key for the loser.
schema.index({ scopeKey: 1, version: -1 }, { unique: true, name: 'scopeKey_version_uniq' });
schema.index({ tenantId: 1, version: -1 });

const APPEND_ONLY_OPS = ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace'];
for (const op of APPEND_ONLY_OPS) {
  schema.pre(op, function appendOnly() {
    throw new Error('CompliancePolicy is append-only; write a new version instead');
  });
}
schema.pre('save', function appendOnlySave() {
  if (!this.isNew) throw new Error('CompliancePolicy is append-only; write a new version instead');
});

export default mongoose.model('CompliancePolicy', schema);
