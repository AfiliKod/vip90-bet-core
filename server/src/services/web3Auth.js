import crypto from 'crypto';
import { ethers } from 'ethers';
import User from '../models/User.js';
import WalletAuthMessage from '../models/WalletAuthMessage.js';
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
 * Pending sign-in messages live in MongoDB (`WalletAuthMessage`, TTL on `expiresAt`), so every
 * process of an install sees the message another one issued and a message is accepted once
 * across all of them (T9.1 F-8).
 *
 * A message belongs to the tenant of the request that issued it (as OAuth state does):
 * a message signed for one operator's host is not accepted on another's, and the same
 * wallet signing in at two operators does not overwrite the other's pending message.
 * Single mode: one (default or empty) tenant on both sides, behaviour unchanged.
 */
function nonceScope(address) {
  const tenantId = getCurrentTenantId();
  const tenant = tenantId == null ? '' : String(tenantId);
  const normalized = address.toLowerCase();
  return { key: `${tenant}|${normalized}`, tenantId: tenant || null, address: normalized };
}

const toEntry = (doc) => (doc
  ? { nonce: doc.nonce, message: doc.message, chainId: doc.chainId, expiresAt: doc.expiresAt.getTime() }
  : null);

async function storeIssued(address, issued) {
  const { key, tenantId, address: normalized } = nonceScope(address);
  // A new message replaces the pending one of the same tenant and address.
  await WalletAuthMessage.replaceOne({ _id: key }, {
    _id: key, tenantId, address: normalized, nonce: issued.nonce, message: issued.message,
    chainId: issued.chainId, expiresAt: new Date(issued.expiresAt),
  }, { upsert: true });
  return issued;
}

async function liveEntry(address) {
  const { key } = nonceScope(address);
  return toEntry(await WalletAuthMessage.findOne({ _id: key, expiresAt: { $gt: new Date() } }).lean());
}

/**
 * Issue the sign-in message for `address` in the current tenant and keep it: login and
 * link accept only this exact text (byte equality), once, until it expires.
 * @returns {Promise<string>} the message the wallet must sign verbatim
 */
export async function issueAuthMessage(address, options = {}) {
  return (await storeIssued(address, createSignInMessage(address, options))).message;
}

/** Issue a sign-in message (see `issueAuthMessage`) and return its nonce. */
export async function setAuthNonce(address, options = {}) {
  return (await storeIssued(address, createSignInMessage(address, options))).nonce;
}

/** The pending message issued for `address` in the current tenant, or null. */
export async function getAuthMessage(address) {
  return (await liveEntry(address))?.message ?? null;
}

export async function getAuthNonce(address) {
  return (await liveEntry(address))?.nonce ?? null;
}

/** Remove the pending message of `address` in the current tenant; its nonce, or null. */
export async function consumeAuthNonce(address) {
  const { key } = nonceScope(address);
  return (await WalletAuthMessage.findOneAndDelete({ _id: key }).lean())?.nonce ?? null;
}

/**
 * Consume the pending entry when `message` is exactly the text issued to `address` in the
 * current tenant and not expired: one atomic delete, so two requests (on any process) with the
 * same signed message cannot both pass. A message that only contains the nonce (relayed from
 * another site, edited) matches nothing and leaves the pending message in place (T9.1 F-2).
 */
async function consumeIssued(address, message) {
  if (typeof message !== 'string') throw createError(401, 'INVALID_NONCE', 'Geçersiz veya süresi dolmuş nonce');
  const { key } = nonceScope(address);
  const doc = await WalletAuthMessage.findOneAndDelete({ _id: key, message, expiresAt: { $gt: new Date() } }).lean();
  if (!doc) throw createError(401, 'INVALID_NONCE', 'Geçersiz veya süresi dolmuş nonce');
  return toEntry(doc);
}

/**
 * Authenticate user with wallet signature
 * @param {Object} params
 * @param {string} params.address - Wallet address (lowercase)
 * @param {string} params.signature - Signed message signature
 * @param {string} params.message - Original message that was signed
 * @param {Object} params.options - { session, walletType, chainId, canCreate }
 *   canCreate: async () => boolean, asked only when no account has this wallet (the route passes the
 *   geo-block decision for `register`); false refuses with 403 GEO_BLOCKED. Signing in to an existing
 *   account is a login and is never geo-blocked.
 * @returns {Object} { user, accessToken, isNewUser }
 */
export async function authenticateWithWallet({ address, signature, message, options = {} }) {
  const { session = null, walletType = 'unknown', canCreate = null } = options;
  
  const normalizedAddress = address.toLowerCase();
  
  // Verify signature
  const recoveredAddress = await recoverAddress(message, signature);
  if (recoveredAddress.toLowerCase() !== normalizedAddress) {
    throw createError(401, 'INVALID_SIGNATURE', 'İmza doğrulanamadı');
  }
  
  // The signed text must be the message this host issued, byte for byte (T9.1 F-2);
  // consumed atomically, so it is accepted once across every process (F-8).
  const issued = await consumeIssued(normalizedAddress, message);
  const chainId = options.chainId ?? issued.chainId;
  
  // Find or create user
  let user = await User.findOne({ walletAddress: normalizedAddress }).session(session);
  let isNewUser = false;
  
  if (!user) {
    if (typeof canCreate === 'function' && !(await canCreate())) {
      throw createError(403, 'GEO_BLOCKED', 'this service is not available in your jurisdiction');
    }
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
  
  const issued = await consumeIssued(normalizedAddress, message);
  const chainId = options.chainId ?? issued.chainId;
  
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