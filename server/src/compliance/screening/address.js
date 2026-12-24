/**
 * Wallet addresses the screening service accepts (pure, no dependencies).
 *
 *   evm   `0x` + 40 hex digits (Ethereum, Arbitrum and other EVM chains), compared in lower case;
 *   tron  base58 `T` + 33 characters (TRON, e.g. a TRC20 withdrawal), kept as written (base58 is case
 *         sensitive).
 *
 * Anything else is a `400 BAD_REQUEST` before any provider is asked.
 */
const EVM = /^0x[0-9a-fA-F]{40}$/;
const TRON = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;

export const ADDRESS_KINDS = Object.freeze(['evm', 'tron']);

/**
 * @param {string} address
 * @returns {{ kind: 'evm'|'tron', address: string }} the address in the form providers and the cache use
 */
export function normaliseAddress(address) {
  const raw = String(address ?? '').trim();
  if (EVM.test(raw)) return { kind: 'evm', address: raw.toLowerCase() };
  if (TRON.test(raw)) return { kind: 'tron', address: raw };
  throw Object.assign(new Error('invalid wallet address'), { status: 400, code: 'BAD_REQUEST' });
}

/** The kind of an address already normalised (or a raw one), null when it is neither. */
export function addressKind(address) {
  try {
    return normaliseAddress(address).kind;
  } catch {
    return null;
  }
}
