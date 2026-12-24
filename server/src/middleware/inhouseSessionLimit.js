import User from '../models/User.js';
import {
  beginInhouseSession,
  closeInhouseSession,
  getActiveInhouseSession,
  isSessionExpired,
  resolveSessionLimitMinutes,
  touchInhouseSession,
} from '../services/inhouseSession.js';
import { routeMatcher } from './routeAuth.js';
import { isInhouseCallbackVerified } from './inhouseCallbackSignature.js';

// The in-house launch, matched like the router CORE mounts matches it (POST, case-insensitive,
// trailing slash ignored), so `/LAUNCH/` cannot start a game without beginning a session.
const isLaunchRequest = routeMatcher({ method: 'POST', paths: ['/launch'] });

/**
 * In-house oturum tavanı + sayaç (2026-10-08).
 *
 * İki bağlama:
 *  - `/launch`  → oturumu başlatır/devam ettirir; tavan aşıldıysa ESKİ oturumu
 *    kapatıp yenisini açar (`req.inhouseSessionRestarted`), böylece sağlayıcı
 *    tarafında yeni bir oturum/token elde edilir. Only when the launch succeeds:
 *    the begin runs on the router's success response (see below), so a launch the
 *    router refuses (risk, responsible gaming, zero balance) leaves no session.
 *  - `/callback` (debit) → her turda tavanı denetler; aşıldıysa oturumu
 *    kapatır ve `{ approved:false, reason:'SESSION_LIMIT_REACHED' }` döner
 *    (engine `BET_REJECTED` üretir, para hareketi olmaz).
 *
 * `/launch` needs the player: app.js authenticates the launch route in front of this layer
 * (middleware/routeAuth.js); before that the mounted router authenticated only inside, this layer saw
 * an anonymous launch and no session was ever begun at launch.
 *
 * Neden `launch`'a bakmak yetmez: crash/roulette gibi uzun ömürlü soket oyunları
 * oyuncu ekrandan çıkmadan saatlerce açık kalabiliyor — tavan ancak her turda
 * denetlenince gerçekten sınırlar.
 */
export function enforceInhouseSessionLimit({
  findUser = (id) => User.findById(id).select('responsibleLimits').lean(),
  // /callback oturumsuz gelir: oyuncu HMAC doğrulamasından sonra gövdedeki
  // externalPlayerId ile çözülür (test için DI).
  findPlayer = (externalPlayerId) => User.findOne({
    $or: [{ _id: externalPlayerId }, { username: externalPlayerId }],
  }).select('_id').lean(),
  sessionService = {
    beginInhouseSession,
    closeInhouseSession,
    getActiveInhouseSession,
    touchInhouseSession,
    resolveSessionLimitMinutes,
    isSessionExpired,
  },
} = {}) {
  return async function inhouseSessionLimit(req, res, next) {
    try {
      // Only a debit callback whose signature CORE verified (verifyInhouseCallback, mounted before
      // this layer): an unsigned request naming another player's externalPlayerId must not bump that
      // player's counters or close their session. The router refuses it (401 INVALID_SIGNATURE).
      const isDebit = req.body?.type === 'debit' && isInhouseCallbackVerified(req);
      const isLaunch = isLaunchRequest(req);
      if (!isDebit && !isLaunch) return next();
      // An anonymous launch is the router's 401; with app.js's launch authentication it never gets here.
      if (isLaunch && !req.user?.id) return next();

      // ── Callback (debit): tavan denetimi + sayaç ──────────────────────
      if (isDebit) {
        const { userId, bet } = await resolvePlayer(req, findPlayer);
        if (!userId) return next();                   // oyuncu çözülemedi → bu katmanın işi değil

        const limitMinutes = await resolveLimit(userId, findUser, sessionService);
        const active = await sessionService.getActiveInhouseSession({ userId });
        if (active && isSessionExpired(active, limitMinutes)) {
          await sessionService.closeInhouseSession({ userId, reason: 'max_duration' });
          return res.status(403).json({ approved: false, reason: 'SESSION_LIMIT_REACHED' });
        }
        await sessionService.touchInhouseSession({ userId, bet });
        return next();
      }

      // ── Launch: oturum başlat/devam ───────────────────────────────────
      // The session is begun only when the launch succeeds. The router behind this layer runs its
      // own launch checks (risk, responsible gaming, zero balance) and may still refuse; beginning
      // here, before them, left an active session behind every refused launch. So the begin is
      // deferred to the router's success response: `res.json` with a status below 400 writes the
      // session first, then sends the response (the game cannot debit before the session exists).
      // An error response begins nothing.
      const { userId } = await resolvePlayer(req, findPlayer);
      if (!userId) return next();
      deferSessionBeginToSuccess(req, res, async () => {
        const { restarted } = await sessionService.beginInhouseSession({
          userId,
          gameId: req.body?.gameId,
          limitMinutes: await resolveLimit(userId, findUser, sessionService),
        });
        req.inhouseSessionRestarted = restarted;
      });
      return next();
    } catch (err) {
      // Oturum defteri hatası oyun akışını durdurmaz (fail-open, services/inhouseSession.js).
      return next(err);
    }
  };
}

/**
 * Run `begin` when the downstream handler answers with `res.json` and a status below 400, before the
 * response is sent. Any failure in `begin` is logged and the response still goes out (fail-open, like
 * the session ledger itself). An error response, or a response not sent through `res.json`, begins
 * nothing.
 */
function deferSessionBeginToSuccess(req, res, begin) {
  const send = res.json.bind(res);
  let done = false;
  res.json = function jsonAfterSessionBegin(body) {
    if (done) return send(body);
    done = true;
    res.json = send;
    if (!(res.statusCode < 400)) return send(body);
    Promise.resolve()
      .then(begin)
      .catch((err) => { console.warn('[inhouseSession] launch session not begun (fail-open):', err?.message); })
      .then(() => { if (!res.headersSent) send(body); });
    return res;
  };
}

async function resolvePlayer(req, findPlayer) {
  if (req.user?.id) return { userId: String(req.user.id), bet: 0 };
  const externalPlayerId = req.body?.externalPlayerId;
  if (!externalPlayerId) return { userId: null, bet: 0 };
  try {
    const user = await findPlayer(externalPlayerId);
    return {
      userId: user?._id ? String(user._id) : null,
      bet: Number(req.body?.bet) || Number(req.body?.amount) || 0,
    };
  } catch {
    return { userId: null, bet: 0 };
  }
}

async function resolveLimit(userId, findUser, sessionService) {
  try {
    const user = await findUser(userId);
    return sessionService.resolveSessionLimitMinutes(user?.responsibleLimits?.sessionTimeoutMin);
  } catch {
    return sessionService.resolveSessionLimitMinutes(null);
  }
}