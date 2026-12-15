// Pure helpers for the tournament pages (spec: docs/superpowers/specs/2026-12-05-tournaments-design.md).

export const PHASES = ['running', 'upcoming', 'finished'];

/** The moment the countdown runs to: start for upcoming, end for running, null otherwise. */
export function countdownTarget(item) {
  if (!item) return null;
  if (item.phase === 'upcoming') return new Date(item.startsAt).getTime();
  if (item.phase === 'running') return new Date(item.endsAt).getTime();
  return null;
}

/** { d, h, m, s } for a non-negative millisecond span. */
export function splitDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return {
    d: Math.floor(total / 86400),
    h: Math.floor((total % 86400) / 3600),
    m: Math.floor((total % 3600) / 60),
    s: total % 60,
  };
}

const pad = (n) => String(n).padStart(2, '0');

/** "2d 03:04:05" style, with the day suffix supplied by the caller (localised). */
export function formatCountdown(ms, daySuffix = 'd') {
  const { d, h, m, s } = splitDuration(ms);
  const clock = `${pad(h)}:${pad(m)}:${pad(s)}`;
  return d > 0 ? `${d}${daySuffix} ${clock}` : clock;
}

/** Share of the running window already elapsed, 0-100. */
export function elapsedPercent(item, now = Date.now()) {
  const a = new Date(item.startsAt).getTime();
  const b = new Date(item.endsAt).getTime();
  if (!(b > a)) return 0;
  return Math.min(100, Math.max(0, ((now - a) / (b - a)) * 100));
}

/** Title shown to players: demo templates are translated, operator titles are shown as written. */
export function tournamentTitle(item, t) {
  if (item?.demoTemplate) {
    const key = `tournaments.template.${item.demoTemplate}`;
    const v = t(key);
    if (v && v !== key) return v;
  }
  return item?.title || '';
}

/** Score with up to 2 decimals and grouping. */
export function formatScore(score, locale) {
  const n = Number(score) || 0;
  return n.toLocaleString(locale || undefined, { maximumFractionDigits: 2 });
}

export const SCOPE_STYLE = {
  casino: { icon: 'casino', from: '#7c3aed', to: '#db2777' },
  sports: { icon: 'sports_soccer', from: '#059669', to: '#0ea5e9' },
  all: { icon: 'emoji_events', from: '#d97706', to: '#dc2626' },
};

/** Medal emoji for the podium, null after 3rd place. */
export function medal(rank) {
  return rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : null;
}

/**
 * Tournaments carry a currency code (e.g. 'USD'); formatMoney takes a currency object.
 * The active currency is reused when the code matches, otherwise a minimal object
 * is built (Intl falls back to the code itself).
 */
export function currencyFor(code, active) {
  if (!code || active?.code === code) return active;
  return { code, symbol: code, locale: active?.locale || 'en-US' };
}

/**
 * Landing page cards: running tournaments first (soonest to end, the API's
 * order), then upcoming ones (soonest to start), at most `limit`.
 */
export function pickHomeTournaments(running, upcoming, limit = 3) {
  const list = [...(Array.isArray(running) ? running : []), ...(Array.isArray(upcoming) ? upcoming : [])];
  const seen = new Set();
  return list.filter(t => t && !seen.has(t.id) && seen.add(t.id)).slice(0, limit);
}
