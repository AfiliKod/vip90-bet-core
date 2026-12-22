import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { walletNonceSchema, walletAuthSchema } from '../validators/auth.js';
import { requireAuth } from '../middleware/auth.js';
import { guestOnly } from '../middleware/guestOnly.js';
import { authLimiter, loginLimiter } from '../middleware/rateLimit.js';
import {
  issueAuthMessage, signInRequestFields,
  authenticateWithWallet, linkWalletToUser, unlinkWallet,
} from '../services/web3Auth.js';
import { setRefreshCookie } from '../services/session.js';
import {
  enrichWithIgamesBalance, enrichWithLockedBalance,
} from '../controllers/auth.js';
import { getSiteName } from '../branding/index.js';
import { geoRegistrationAllowed } from '../middleware/geoBlock.js';

const r = Router();
const testMode = process.env.NODE_ENV === 'test' || process.env.E2E_TEST === 'true';
const conditionalAuthLimiter = testMode ? (req, res, next) => next() : authLimiter;

// POST /api/auth/wallet/nonce — hem giriş hem hesaba bağlama için kullanılır,
// bu yüzden auth gerektirmez.
// Yanıttaki mesaj EIP-4361 biçimindedir (alan adı = isteğin host'u) ve sunucuda
// saklanır: /login ve /link yalnız bu metnin aynısını kabul eder (T9.1 F-2).
r.post('/nonce', conditionalAuthLimiter, validate(walletNonceSchema), async (req, res, next) => {
  try {
    const message = await issueAuthMessage(req.validated.address, {
      ...signInRequestFields(req),
      chainId: req.validated.chainId,
      siteName: (await getSiteName()) || req.hostname,
    });
    res.json({ message });
  } catch (e) { next(e); }
});

// POST /api/auth/wallet/login — cüzdanla giriş (yeni kullanıcı ise otomatik oluşturur).
// Geo-block (`register`): only when the wallet has no account yet; signing in is never geo-blocked.
r.post('/login', guestOnly, testMode ? (req, res, next) => next() : loginLimiter, validate(walletAuthSchema), async (req, res, next) => {
  try {
    const { address, signature, message, walletType, chainId } = req.validated;
    const { user, requires2fa, challengeToken, accessToken, refreshToken, amr } = await authenticateWithWallet({
      address, signature, message, options: { walletType, chainId, canCreate: () => geoRegistrationAllowed(req) },
    });
    // 2FA'lı hesap: cookie/token yok, kullanıcı nesnesi yok — yalnız challenge.
    if (requires2fa) return res.json({ requires2fa: true, challengeToken });
    setRefreshCookie(res, refreshToken);
    const obj = user.toSafeObject();
    await enrichWithIgamesBalance(user, obj);
    await enrichWithLockedBalance(user, obj);
    res.json({ accessToken, user: obj, amr });
  } catch (e) { next(e); }
});

// POST /api/auth/wallet/link — mevcut hesaba cüzdan bağla
r.post('/link', requireAuth, validate(walletAuthSchema), async (req, res, next) => {
  try {
    const { address, signature, message, walletType, chainId } = req.validated;
    const user = await linkWalletToUser({
      userId: req.user.id, address, signature, message, options: { walletType, chainId },
    });
    res.json({ user });
  } catch (e) { next(e); }
});

// DELETE /api/auth/wallet — cüzdan bağını kaldır
r.delete('/', requireAuth, async (req, res, next) => {
  try {
    const user = await unlinkWallet(req.user.id);
    res.json({ user });
  } catch (e) { next(e); }
});

export default r;
