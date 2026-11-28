// Promotion texts are written by the operator. Money must follow the active
// currency, so a description uses placeholders instead of a typed amount:
//   {amount}  -> the promotion amount (the cap for a deposit match), formatted
//   {percent} -> the deposit match share (welcome), default 100
import { formatMoney } from './money.js';

export const DEFAULT_MATCH_PERCENT = 100;

export function isDepositMatch(promo) {
  return promo?.type === 'welcome';
}

export function matchPercentOf(promo) {
  const p = Number(promo?.matchPercent);
  return Number.isFinite(p) && p > 0 ? p : DEFAULT_MATCH_PERCENT;
}

export function renderPromoText(text, promo, format = formatMoney) {
  if (!text) return '';
  return String(text)
    .replace(/\{amount\}/g, () => format(promo?.amount))
    .replace(/\{percent\}/g, () => String(matchPercentOf(promo)));
}
