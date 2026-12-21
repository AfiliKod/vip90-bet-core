import Event from '../models/Event.js';
import Bet from '../models/Bet.js';
import { createError } from '../middleware/error.js';
import { buildSummaryTree } from '../utils/summaryTree.js';
import { getBettingDisplaySettings } from '../services/bettingDisplaySettings.js';
import escapeStringRegexp from 'escape-string-regexp';

// Liste görünümünde (MiniEventCard/HeroSlider) sadece bu market tipleri gösteriliyor —
// bir event'te ortalama ~40 market / ~190 odds var ama listede en fazla 3'ü render ediliyor.
// Detay sayfası (GET /events/:id) ve admin panel (?full=1) hâlâ markets'i tam döndürüyor.
const LIST_MARKET_TYPES = new Set(['maç_sonucu', 'alt_üst', 'handikap']);

// Özet aggregation'ı (summary) için upcoming filtresi. list kendi filtresini ayrıca
// kuruyor ama archivedAt: null ve gelecek penceresi (FUTURE_WINDOW) burayla aynı tutulur.
function baseUpcomingMatch(status) {
  const futureLimit = new Date(Date.now() + FUTURE_WINDOW_MS);
  const m = { status: String(status || 'upcoming'), archivedAt: null };
  if (m.status === 'upcoming') m.startTime = { $lte: futureLimit };
  return m;
}

// "Yaklaşanlar" görünümünde bugünden bu kadar uzağa kadar olan etkinlikler gösterilir —
// oddsSourceUpcomingSync.js'in DB'ye kaydettiği ufukla (HORIZON_MS, 30 gün) AYNI
// tutulmalı; daha dar olursa (önceden 14'tü) senkronize edilmiş etkinlikler DB'de
// durup sayaçlarda/listede hiç görünmez — kullanıcı fark etti (bkz. memory).
// full=1 (admin) istekleri bu sınırdan muaftır.
const FUTURE_WINDOW_DAYS = 30;
const FUTURE_WINDOW_MS = FUTURE_WINDOW_DAYS * 24 * 60 * 60 * 1000;

// Kısa TTL cache — sık tekrarlanan aynı sport+status kombinasyonlarının DB'ye
// tekrar tekrar gitmesini önler (bkz. igamesCasinoService.js'teki aynı desen).
// Oranlar/skorlar zaten socket.io ile anlık güncellendiği için bu kısa
// pencere gerçek zamanlılığı gözle görülür şekilde bozmaz.
const LIST_CACHE_TTL_MS = 5 * 1000;
const listCache = new Map();

function getCachedList(key) {
  const entry = listCache.get(key);
  if (entry && entry.expiresAt > Date.now()) return entry.data;
  if (entry) listCache.delete(key);
  return null;
}

function setCachedList(key, data) {
  listCache.set(key, { data, expiresAt: Date.now() + LIST_CACHE_TTL_MS });
}

// Sadece testler için — cache'i temizler.
export function _clearListCacheForTests() {
  listCache.clear();
}

function trimMarketsForList(markets) {
  if (!Array.isArray(markets) || markets.length === 0) return [];
  const kept = [];
  const seen = new Set();
  for (const m of markets) {
    if (LIST_MARKET_TYPES.has(m.type) && !seen.has(m.type)) {
      kept.push(m);
      seen.add(m.type);
    }
  }
  // markets[0] her zaman korunur — client'taki "maç_sonucu yoksa markets[0]'a düş" fallback'i bozulmasın diye
  if (!seen.has(markets[0].type)) kept.unshift(markets[0]);
  return kept;
}

/**
 * Mongo filter for GET /events. `hasOdds=1` keeps only events that have at
 * least one market: the feed lists many matches (lower leagues, the next
 * hour) before their odds arrive, so a "first N upcoming" query without it
 * can return almost nothing a player can bet on (landing page "Featured
 * Matches").
 */
export function buildListFilter(query = {}, now = Date.now()) {
  const { sport, status, full, country, league, search, hasOdds } = query;
  const isFull = full === '1' || full === 'true';
  const futureLimit = new Date(now + FUTURE_WINDOW_MS);

  const filter = {};
  if (sport && sport !== 'all') filter.sport = String(sport);
  if (country != null) filter.country = String(country);
  if (league) filter.league = String(league);
  if (hasOdds === '1' || hasOdds === 'true') filter['markets.0'] = { $exists: true };
  if (search && String(search).trim()) {
    const rx = new RegExp(escapeStringRegexp(String(search).trim()), 'i');
    filter.$or = [
      { 'homeTeam.name': rx },
      { 'awayTeam.name': rx },
      { league: rx },
    ];
  }

  if (status) {
    filter.status = String(status);
    // Arşivlenmiş etkinlikler hem live hem upcoming isteklerinden hariç — summary
    // (baseUpcomingMatch) ve else dalıyla tutarlı olsun diye.
    filter.archivedAt = null;
    // "Yaklaşanlar" (status=upcoming) açık isteğinde de gelecek penceresi
    // sınırı uygulanır — full=1 (admin) hariç. Önceden bu yolda HİÇ sınır
    // yoktu (DB'deki tüm upcoming kayıtları dönebiliyordu).
    if (!isFull && String(status) === 'upcoming') {
      filter.startTime = { $lte: futureLimit };
    }
  } else {
    // Canlı etkinlikler her zaman + yaklaşanlar (son 3 saat ile FUTURE_WINDOW_DAYS gün arası)
    const cutoff = new Date(now - 3 * 60 * 60 * 1000);
    const liveUpcoming = [
      { status: 'live' },
      { status: 'upcoming', startTime: { $gt: cutoff, ...(isFull ? {} : { $lte: futureLimit }) } },
    ];
    // search zaten filter.$or set etmiş olabilir — onu ezme, $and ile birleştir.
    if (filter.$or) {
      filter.$and = [{ $or: filter.$or }, { $or: liveUpcoming }];
      delete filter.$or;
    } else {
      filter.$or = liveUpcoming;
    }
    filter.archivedAt = null;
  }
  return filter;
}

export async function list(req, res, next) {
  try {
    const { sport, status, page = 1, limit = 2000, full, country, league, search, hasOdds } = req.query;
    const isFull = full === '1' || full === 'true';

    const cacheable = !isFull && +page === 1 && !search;
    const cacheKey = cacheable
      ? `${sport || 'all'}|${status || ''}|${limit}|${country || ''}|${league || ''}|${search || ''}|${hasOdds || ''}`
      : null;
    if (cacheable) {
      const cached = getCachedList(cacheKey);
      if (cached) return res.json(cached);
    }

    const filter = buildListFilter(req.query);

    const events = await Event.find(filter)
      .sort({ startTime: 1 })
      .limit(+limit)
      .skip((+page - 1) * +limit)
      .lean();

    if (isFull) {
      return res.json({ events });
    }

    const trimmed = events.map(ev => ({
      ...ev,
      marketsCount: ev.markets?.length ?? 0,
      markets: trimMarketsForList(ev.markets),
    }));
    const responseBody = { events: trimmed };
    if (cacheable) setCachedList(cacheKey, responseBody);
    res.json(responseBody);
  } catch (e) {
    next(e);
  }
}

export async function getById(req, res, next) {
  try {
    const event = await Event.findById(req.params.id);
    if (!event) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Etkinlik bulunamadı' }
      });
    }
    res.json({ event });
  } catch (e) {
    next(e);
  }
}

/**
 * Admin panelin "Öncelikli Ülke" dropdown'ını doldurmak için — Event.country
 * serbest metin (ISO kodu değil, bkz. bettingDisplaySettings.js) olduğundan
 * yazım hatasına açık bir text input yerine kaynakta GERÇEKTEN var olan
 * değerleri döner. `?sport=` verilmezse tüm sporlardaki distinct ülkeler döner.
 */
export async function countries(req, res, next) {
  try {
    const sport = req.query.sport ? String(req.query.sport) : null;
    const match = { archivedAt: null, country: { $nin: [null, ''] } };
    if (sport) match.sport = sport;
    const rows = await Event.distinct('country', match);
    res.json({ countries: rows.sort((a, b) => a.localeCompare(b, 'tr')) });
  } catch (e) { next(e); }
}

export async function summary(req, res, next) {
  try {
    const status = req.query.status || 'upcoming';
    const cacheKey = `summary|${status}`;
    const cached = getCachedList(cacheKey);
    if (cached) return res.json(cached);

    const [rows, { prioritySport, priorityCountry }] = await Promise.all([
      Event.aggregate([
        { $match: baseUpcomingMatch(status) },
        { $group: { _id: { sport: '$sport', country: '$country', league: '$league' }, count: { $sum: 1 } } },
      ]),
      getBettingDisplaySettings(),
    ]);
    const flat = rows.map(r => ({
      sport: r._id.sport, country: r._id.country || '', league: r._id.league, count: r.count,
    }));
    const tree = { ...buildSummaryTree(flat, { prioritySport, priorityCountry }), prioritySport, priorityCountry };
    setCachedList(cacheKey, tree);
    res.json(tree);
  } catch (e) { next(e); }
}

