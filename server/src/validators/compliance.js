import { z } from 'zod';
import { KYC_ACTIONS } from '../compliance/rules.js';

const limit = z.number().positive().max(1e12).nullable().optional();

/** Typed policy rules (T2.3). Every field is optional: missing = no opinion at this level. */
export const policyRulesSchema = z.object({
  blockedCountries: z.array(z.string().trim().regex(/^[A-Za-z]{2}$/, 'ISO 3166-1 alpha-2 code expected')).max(250).optional(),
  minimumAge: z.number().int().min(1).max(99).nullable().optional(),
  kycRequiredFor: z.array(z.enum(KYC_ACTIONS)).max(KYC_ACTIONS.length).optional(),
  // At least one code when set; send null (or omit) for "unrestricted".
  allowedCurrencies: z.array(z.string().trim().regex(/^[A-Za-z0-9]{2,10}$/)).min(1).max(100).nullable().optional(),
  blockedProducts: z.array(z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,39}$/)).max(50).optional(),
  depositLimits: z.object({ daily: limit, weekly: limit, monthly: limit }).strict().optional(),
  selfExclusionRequired: z.boolean().nullable().optional(),
}).strict();

export const writePolicySchema = z.object({
  rules: policyRulesSchema,
  note: z.string().max(2000).optional(),
  // Optimistic lock: the version the writer last read (0 when none exists yet).
  expectedVersion: z.number().int().min(0).optional(),
}).strict();

export const tenantJurisdictionsSchema = z.object({
  jurisdictionIds: z.array(z.string().regex(/^[0-9a-f]{24}$/i)).max(20),
}).strict();
