/**
 * Chainalysis Sanctions Oracle: the contract address per chain id. Data, not logic: add a chain here
 * only from the vendor's published list, with the date it was checked.
 *
 * Source: Chainalysis, "Chainalysis Oracle for sanctions screening" (public documentation of the
 * on-chain Sanctions Oracle, `isSanctioned(address) returns (bool)`). The same list of sanctioned
 * EVM addresses is published on every chain the oracle is deployed to.
 *
 *   42161  Arbitrum One  0x40C57923924B5c5c5455c48D93317139ADDaC8fb  code present and answering, checked 2026-12-22
 *
 * Not deployed on Arbitrum Sepolia (421614) or on local test chains: the adapter refuses those chains
 * (./oracle.js) rather than answer "not sanctioned" from a contract that does not exist.
 */
export const SANCTIONS_ORACLE_ADDRESSES = Object.freeze({
  42161: '0x40C57923924B5c5c5455c48D93317139ADDaC8fb',
});

/** The oracle address on `chainId`, or null when the oracle is not known there. */
export function sanctionsOracleAddress(chainId) {
  const id = Number(chainId);
  return Number.isInteger(id) && Object.hasOwn(SANCTIONS_ORACLE_ADDRESSES, id) ? SANCTIONS_ORACLE_ADDRESSES[id] : null;
}
