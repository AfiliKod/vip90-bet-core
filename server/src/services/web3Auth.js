import crypto from 'crypto';
import { ethers } from 'ethers';
import User from '../models/User.js';
import { createError } from '../middleware/error.js';
import { issueSession } from './session.js';
import { createProviderUser, providerUsernameCandidates } from './providerUsername.js';
import { getCurrentTenantId } from '../tenancy/context.js';

/**
 * EVM wallet signature verification and authentication service
 */

/**
 * Recover Ethereum address from signed message
 * @param {string} message - The message that was signed
 * @param {string} signature - The signature (hex string, can include 0x prefix)
 * @returns {string} Recovered address (lowercase, checksum)
 */
export async function recoverAddress(message, signature) {
  // Normalize signature
  let sig = signature.startsWith('0x') ? signature.slice(2) : signature;
  
  // Ensure signature is 65 bytes (130 hex chars)
  if (sig.length !== 130) {
    throw new Error('Invalid signature length');
  }
  
  // Use ethers.js for signature recovery - it handles everything internally
  const recoveredAddress = ethers.verifyMessage(message, signature);
  return recoveredAddress.toLowerCase();
}

export const AUTH_MESSAGE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_CHAIN_ID = 1;

const oneLine = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();

/**
 * The sign-in message, in the EIP-4361 (Sign-In with Ethereum) layout so wallets that
 * understand it can compare `domain` with the page that asks for the signature.
 * The server issues it and later accepts only this exact text (T9.1 F-2).
 * @param {{ domain: string, uri: string, address: string, statement: string, chainId: number,
 *   nonce: string, issuedAt: string, expirationTime: string }} fields
 * @returns {string}
 */
export function buildSignInMessage({ domain, uri, address, statement, chainId, nonce, issuedAt, expirationTime }) {
  return [
    `${oneLine(domain)} wants you to sign in with your Ethereum account:`,
    ethers.getAddress(address),
    '',
    oneLine(statement),
    '',
    `URI: ${oneLine(uri)}`,
    'Version: 1',
    `Chain ID: ${chainId}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
    `Expiration Time: ${expirationTime}`,
  ].join('\n');
}

/** The statement line of the sign-in message. */
export function signInStatement(siteName = 'VIP90.bet') {
  return `${oneLine(siteName) || 'VIP90.bet'} hesabınıza giriş yapın. Bu imza işlem göndermez ve ücret doğurmaz.`;
}

/**
 * The `domain` and `uri` of a sign-in message: the host the request reached, as tenant
 * resolution sees it (`req.hostname`, so a host chosen by the operator's proxy), never a
 * header the browser or a relaying site supplies (Origin, Referer).
 * @param {import('express').Request} req
 */
export function signInRequestFields(req) {
  const domain = String(req.hostname || 'localhost').toLowerCase();
  return { domain, uri: `${req.protocol || 'https'}://${domain}` };
}

/**
 * Build a sign-in message with a fresh nonce. Pure: the caller stores the result.
 * @param {string} address
 * @param {{ domain?: string, uri?: string, chainId?: number, siteName?: string, now?: number, ttlMs?: number }} [options]
 * @returns {{ nonce: string, message: string, chainId: number, expiresAt: number }}
 */
export function createSignInMessage(address, {
  domain = 'localhost', uri, chainId, siteName, now = Date.now(), ttlMs = AUTH_MESSAGE_TTL_MS,
} = {}) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const effectiveChainId = Number.isInteger(chainId) && chainId > 0 ? chainId : DEFAULT_CHAIN_ID;
  const expiresAt = now + ttlMs;
  const message = buildSignInMessage({
    domain,
    uri: uri || `https://${domain}`,
    address,
    statement: signInStatement(siteName),
    chainId: effectiveChainId,
    nonce,
    issuedAt: new Date(now).toISOString(),
    expirationTime: new Date(expiresAt).toISOString(),
  });
  return { nonce, message, chainId: effectiveChainId, expiresAt };
}

/**
 * Pending sign-in messages. In production, this should be in Redis with TTL (T9.1 F-8).
 */
const nonceStore = new Map(); // `${tenant}|${address}` -> { nonce, message, chainId, expiresAt }

// A nonce belongs to the tenant of the request that issued it (as OAuth state does):
// a message signed for one operator's host is not accepted on another's, and the same
// wallet signing in at two operators does not overwrite the other's pending nonce.
// Single mode: one (default or empty) tenant on both sides, behaviour unchanged.
function nonceKey(address) {
  const tenantId = getCurrentTenantId();
  return `${tenantId == null ? '' : String(tenantId)}|${address.toLowerCase()}`;
}

function liveEntry(address) {
  const key = nonceKey(address);
  const entry = nonceStore.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    nonceStore.delete(key);
    return null;
  }
  return entry;
}

/**
 * Issue the sign-in message for `address` in the current tenant and keep it: login and
 * link accept only this exact text (byte equality), until it expires or is used.
 * @returns {string} the message the wallet must sign verbatim
 */
export function issueAuthMessage(address, options = {}) {
  const issued = createSignInMessage(address, options);
  nonceStore.set(nonceKey(address), issued);
  return issued.message;
}

/** Issue a sign-in message (see `issueAuthMessage`) and return its nonce. */
export function setAuthNonce(address, options = {}) {
  const issued = createSignInMessage(address, options);
  nonceStore.set(nonceKey(address), issued);
  return issued.nonce;
}

/** The pending message issued for `address` in the current tenant, or null. */
export function getAuthMessage(address) {
  return liveEntry(address)?.message ?? null;
}

export function getAuthNonce(address) {
  return liveEntry(address)?.nonce ?? null;
}

export function consumeAuthNonce(address) {
  const normalized = nonceKey(address);
  const entry = nonceStore.get(normalized);
  if (entry) nonceStore.delete(normalized);
  return entry?.nonce || null;
}

/**
 * The pending entry when `message` is exactly the text issued to `address` in the current
 * tenant; a message that only contains the nonce (relayed from another site, edited) is
 * refused (T9.1 F-2).
 */
function issuedEntryFor(address, message) {
  const entry = liveEntry(address);
  if (!entry || typeof message !== 'string' || message !== entry.message) {
    throw createError(401, 'INVALID_NONCE', 'Geçersiz veya süresi dolmuş nonce');
  }
  return entry;
}

/**
 * Authenticate user with wallet signature
 * @param {Object} params
 * @param {string} params.address - Wallet address (lowercase)
 * @param {string} params.signature - Signed message signature
 * @param {string} params.message - Original message that was signed
 * @param {Object} params.options - { session, walletType, chainId }
 * @returns {Object} { user, accessToken, isNewUser }
 */
export async function authenticateWithWallet({ address, signature, message, options = {} }) {
  const { session = null, walletType = 'unknown' } = options;
  
  const normalizedAddress = address.toLowerCase();
  
  // Verify signature
  const recoveredAddress = await recoverAddress(message, signature);
  if (recoveredAddress.toLowerCase() !== normalizedAddress) {
    throw createError(401, 'INVALID_SIGNATURE', 'İmza doğrulanamadı');
  }
  
  // The signed text must be the message this host issued, byte for byte (T9.1 F-2).
  const issued = issuedEntryFor(normalizedAddress, message);
  const chainId = options.chainId ?? issued.chainId;
  
  // Consume nonce (single use)
  consumeAuthNonce(normalizedAddress);
  
  // Find or create user
  let user = await User.findOne({ walletAddress: normalizedAddress }).session(session);
  let isNewUser = false;
  
  if (!user) {
    // Create new user with wallet. F1: web3_ is a reserved prefix, but the
    // base (first 8 hex digits) can still be taken by another wallet sharing
    // them: bounded candidates like the Telegram/Google logins.
    const { user: created, created: isCreated } = await createProviderUser(
      providerUsernameCandidates(`web3_${normalizedAddress.slice(2, 10)}`, normalizedAddress),
      (username) => ({
        username,
        email: `${normalizedAddress}@web3.vip90.local`, // Synthetic email
        password: crypto.randomBytes(32).toString('hex'), // Random password, wallet auth only
        walletAddress: normalizedAddress,
        walletType,
        walletConnectedAt: new Date(),
        walletChainId: chainId,
        emailVerified: true, // Wallet auth bypasses email verification
      }),
      {
        session,
        // Concurrent first login with the same wallet: the winner.
        findWinner: (e) => (e?.keyPattern?.walletAddress || e?.keyPattern?.email ? User.findOne({ walletAddress: normalizedAddress }) : null),
      },
    );
    user = created;
    isNewUser = isCreated;
  } else {
    // Update wallet info if changed
    if (user.walletType !== walletType) user.walletType = walletType;
    if (user.walletChainId !== chainId) user.walletChainId = chainId;
    user.walletConnectedAt = new Date();
    await user.save({ session });
  }
  
  // Generate tokens — P6 düzeltmesi: önceden yalnızca accessToken
  // dönüyordu, refreshToken hiç üretilmiyordu (normal login/sosyal giriş
  // ile tutarsızlık — cüzdanla giren kullanıcı access token süresi (15dk)
  // dolunca sessizce çıkışa düşerdi).
  const sessionResult = await issueSession(user, { method: 'wallet' });

  return { user, ...sessionResult, isNewUser };
}

/**
 * Link wallet to existing user account
 * @param {Object} params
 * @param {string} params.userId - Existing user ID
 * @param {string} params.address - Wallet address
 * @param {string} params.signature - Signed message
 * @param {string} params.message - Original message
 * @param {Object} params.options - { session, walletType, chainId }
 */
export async function linkWalletToUser({ userId, address, signature, message, options = {} }) {
  const { session = null, walletType = 'unknown' } = options;
  
  const normalizedAddress = address.toLowerCase();
  
  // Check if wallet already linked to another user
  const existingUser = await User.findOne({ walletAddress: normalizedAddress }).session(session);
  if (existingUser && !existingUser._id.equals(userId)) {
    throw createError(409, 'WALLET_ALREADY_LINKED', 'Bu cüzdan zaten başka bir hesaba bağlı');
  }
  
  // Verify signature
  const recoveredAddress = await recoverAddress(message, signature);
  if (recoveredAddress.toLowerCase() !== normalizedAddress) {
    throw createError(401, 'INVALID_SIGNATURE', 'İmza doğrulanamadı');
  }
  
  const issued = issuedEntryFor(normalizedAddress, message);
  const chainId = options.chainId ?? issued.chainId;
  consumeAuthNonce(normalizedAddress);
  
  // Link wallet
  const user = await User.findByIdAndUpdate(userId, {
    walletAddress: normalizedAddress,
    walletType,
    walletConnectedAt: new Date(),
    walletChainId: chainId,
  }, { new: true, session }).select('-password');
  
  if (!user) throw createError(404, 'USER_NOT_FOUND', 'Kullanıcı bulunamadı');
  
  return user;
}

/**
 * Unlink wallet from user
 */
export async function unlinkWallet(userId, options = {}) {
  const { session = null } = options;
  
  const user = await User.findByIdAndUpdate(userId, {
    walletAddress: null,
    walletType: null,
    walletConnectedAt: null,
    walletChainId: null,
  }, { new: true, session }).select('-password');
  
  if (!user) throw createError(404, 'USER_NOT_FOUND', 'Kullanıcı bulunamadı');
  
  return user;
}

/**
 * Get user by wallet address
 */
export async function getUserByWallet(address) {
  const normalized = address.toLowerCase();
  return User.findOne({ walletAddress: normalized }).select('-password');
}

/**
 * Check if wallet is linked to a user
 */
export async function isWalletLinked(address) {
  const normalized = address.toLowerCase();
  const user = await User.findOne({ walletAddress: normalized }).select('_id');
  return !!user;
}