/**
 * Chainalysis Sanctions Oracle adapter (screening setting `provider: chainalysis-oracle`): an on-chain
 * read, no vendor account or key.
 *
 *   eth_call { to: <oracle on the chain>, data: 0xdf592f7d ++ abi.encode(address) }   isSanctioned(address)
 *   → a 32-byte boolean: 1 → blocked (`CHAINALYSIS_ORACLE_SANCTIONED`), 0 → clear.
 *
 * The call goes to the JSON-RPC URL configured for the oracle's chain (`rpcUrl`). The oracle answers
 * sanctions designations only (no risk scoring) and only for EVM addresses: a TRON address is refused
 * (an error, so the screening fails closed) rather than answered "clear" from a list that cannot contain
 * it. Anything else unexpected (an RPC error, an empty answer because no contract is there, a value that
 * is not a boolean) is an error too.
 */
import { requestJson, badShape, ScreeningProviderError } from './http.js';
import { sanctionsOracleAddress } from './oracleAddresses.js';

/** `bytes4(keccak256("isSanctioned(address)"))`. */
export const IS_SANCTIONED_SELECTOR = '0xdf592f7d';

const WORD = /^0x[0-9a-f]{64}$/;

/** The call data for `isSanctioned(address)` (exported for tests). */
export function isSanctionedCallData(address) {
  const hex = String(address).toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(hex)) throw new Error('isSanctioned needs a 20-byte address');
  return `${IS_SANCTIONED_SELECTOR}${hex.padStart(64, '0')}`;
}

/**
 * @param {{ oracleChainId: number|null, rpcUrl: string, timeoutMs: number }} cfg
 * @param {{ fetch?: typeof fetch }} [deps]
 */
export function createChainalysisOracleProvider(cfg, { fetch: fetchImpl = globalThis.fetch } = {}) {
  const name = 'chainalysis-oracle';
  const oracle = sanctionsOracleAddress(cfg.oracleChainId);
  if (!oracle) {
    throw new Error(`${name}: no Sanctions Oracle is known on chain ${cfg.oracleChainId ?? 'unset'}; `
      + 'set oracleChainId to a chain with an entry (42161, Arbitrum One) or choose another provider');
  }
  if (!cfg.rpcUrl) throw new Error(`${name}: no RPC URL for chain ${cfg.oracleChainId}`);
  let id = 0;
  return {
    name,
    oracle,
    chainId: cfg.oracleChainId,
    async screen(address, { kind = 'evm' } = {}) {
      if (kind !== 'evm') {
        throw new ScreeningProviderError(`${name}: the oracle answers EVM addresses only, not ${kind}`, { provider: name, kind: 'shape' });
      }
      const { body } = await requestJson({
        provider: name, fetch: fetchImpl, timeoutMs: cfg.timeoutMs, method: 'POST', url: cfg.rpcUrl,
        body: { jsonrpc: '2.0', id: ++id, method: 'eth_call', params: [{ to: oracle, data: isSanctionedCallData(address) }, 'latest'] },
      });
      if (!body || typeof body !== 'object') throw badShape(name, 'empty body');
      if (body.error) throw badShape(name, `RPC error ${body.error?.code ?? ''}`.trim());
      const result = String(body.result ?? '').toLowerCase();
      if (result === '0x') throw badShape(name, `no contract answers at ${oracle} on chain ${cfg.oracleChainId}`);
      if (!WORD.test(result)) throw badShape(name, 'result is not a 32-byte word');
      const value = BigInt(result);
      if (value === 1n) return { decision: 'blocked', reasons: ['CHAINALYSIS_ORACLE_SANCTIONED'], providerRef: null };
      if (value === 0n) return { decision: 'clear', reasons: [], providerRef: null };
      throw badShape(name, 'result is not a boolean');
    },
  };
}
