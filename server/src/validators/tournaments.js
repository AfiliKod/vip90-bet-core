import { z } from 'zod';
import { validatePercents } from '../services/tournaments/engine.js';

const money = z.coerce.number().min(0).max(1e9);
const date = z.coerce.date();

const fields = {
  title: z.string().trim().min(3).max(120),
  description: z.string().max(2000).optional().default(''),
  imageUrl: z.string().max(500).optional().default(''),
  scope: z.enum(['casino', 'sports', 'all']),
  scoring: z.enum(['wager', 'wins', 'odds']),
  startsAt: date,
  endsAt: date,
  entryFee: money.optional().default(0),
  poolContributionPct: z.coerce.number().min(0).max(100).optional().default(80),
  poolPerEntry: money.optional().default(0),
  guaranteedPool: money.optional().default(0),
  maxPool: money.optional().default(0),
  maxParticipants: z.coerce.number().int().min(0).max(1e6).optional().default(0),
  minBet: money.optional().default(0),
  minOdds: z.coerce.number().min(1).max(1000).optional().default(1),
  prizePercents: z.array(z.coerce.number()).optional(),
  isDemo: z.boolean().optional().default(false),
};

function rules(v, ctx) {
  if (v.startsAt && v.endsAt && !(v.endsAt > v.startsAt)) {
    ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'endsAt must be after startsAt' });
  }
  if (v.scoring === 'odds' && v.scope && v.scope !== 'sports') {
    ctx.addIssue({ code: 'custom', path: ['scoring'], message: 'odds scoring needs the sports scope' });
  }
  if (v.prizePercents && !validatePercents(v.prizePercents)) {
    ctx.addIssue({ code: 'custom', path: ['prizePercents'], message: 'prize percentages must be positive and add up to 100' });
  }
}

export const createTournamentSchema = z.object(fields).superRefine(rules);

/** Partial update; the controller narrows what may change once players joined. */
export const updateTournamentSchema = z.object(
  Object.fromEntries(Object.entries(fields).filter(([k]) => k !== 'isDemo').map(([k, v]) => [k, v instanceof z.ZodDefault ? v.removeDefault().optional() : v.optional()])),
).superRefine(rules);

export const addDemoPlayersSchema = z.object({ count: z.coerce.number().int().min(1).max(200) });
export const autopilotSchema = z.object({ enabled: z.boolean() });
