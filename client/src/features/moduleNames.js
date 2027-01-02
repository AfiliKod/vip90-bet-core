/** i18n keys for module names (the server's titles are operator-language text). */
export const MODULE_ORDER = Object.freeze([
  'betting', 'casino-content', 'inhouse-games', 'crypto-payment', 'slikair-payment', 'kyc-verification', 'sms-gateway',
]);

export function moduleNameKey(id) {
  return `modules.name.${String(id).replace(/-([a-z])/g, (_, c) => c.toUpperCase())}`;
}

/** Payment modules are locked server-side in homologation, whatever their toggle says. */
export const PAYMENT_MODULES = Object.freeze(['crypto-payment', 'slikair-payment']);
