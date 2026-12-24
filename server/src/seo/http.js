/**
 * SEO'nun HTTP katmanı: robots/sitemap, herkese açık ayar ucu, SPA fallback
 * (head enjeksiyonu + geçersiz rota için gerçek 404) ve dinamik CSP.
 * Bağımlılıklar enjekte edilir (testte mock).
 */
import { Router } from 'express';
import helmet from 'helmet';
import { readFile } from 'fs/promises';
import { readFileSync } from 'fs';
import { seoStore } from './store.js';
import { getTenancyMode } from '../config/tenancy.js';
import {
  buildSeoTags, injectIntoHtml, seoCspExtras, buildRobotsTxt, buildSitemapXml,
  resolveBaseUrl, isPrivatePath,
} from './render.js';
import { compileRoutes, matchRoute } from '../../../shared/route-matcher.js';

/** Sitemap'te her zaman bulunan çekirdek rotalar (modül açıksa). */
const CORE_ROUTES = [
  { path: '/', module: null },
  { path: '/sports-betting', module: 'betting' },
  { path: '/live-betting', module: 'betting' },
  { path: '/casino', module: 'casino-content' },
];

/**
 * Kalıcı olarak taşınan yollar (eski → yeni). SPA fallback bunlara 301 döner
 * (query string korunur), böylece arama motoru indeksi ve yer imleri yeni yola
 * geçer. İstemcide de aynı eşleme `Navigate` ile vardır (uygulama içi geçiş).
 */
export const LEGACY_REDIRECTS = {
  '/bahis': '/sports-betting',
  '/canli': '/live-betting',
};

/** StaticPage tablosu okunamazsa kullanılan, App.jsx'te var olan herkese açık sayfalar. */
export const FALLBACK_PUBLIC_ROUTES = [
  '/about', '/career', '/press', '/contact',
  '/legal/terms', '/legal/user-agreement', '/legal/privacy', '/legal/kvkk',
  '/legal/cookies', '/legal/bonus-terms', '/legal/responsible-gaming',
];

async function defaultStaticRoutes() {
  const { getPublicPageList } = await import('../services/staticPages.js');
  const pages = await getPublicPageList();
  return pages.map(p => p.route).filter(Boolean);
}

async function defaultIsModuleUsable(id) {
  const { isModuleUsable } = await import('../services/licensing/index.js');
  return isModuleUsable(id);
}

export function createSeoPublicRouter({
  store = seoStore,
  getStaticRoutes = defaultStaticRoutes,
  isModuleUsable = defaultIsModuleUsable,
} = {}) {
  const r = Router();

  r.get('/robots.txt', async (req, res, next) => {
    try {
      const seo = await store.get();
      res.set('Cache-Control', 'public, max-age=300');
      res.type('text/plain').send(buildRobotsTxt(seo, resolveBaseUrl(seo, req)));
    } catch (e) { next(e); }
  });

  r.get('/sitemap.xml', async (req, res, next) => {
    try {
      const seo = await store.get();
      const base = resolveBaseUrl(seo, req);
      if (seo.indexing === 'noindex' || !base) return res.status(404).type('text/plain').send('Not found');
      const paths = [];
      for (const c of CORE_ROUTES) {
        let ok = true;
        if (c.module) { try { ok = await isModuleUsable(c.module); } catch { ok = true; } }
        if (ok) paths.push(c.path);
      }
      let statics;
      try { statics = await getStaticRoutes(); } catch { statics = FALLBACK_PUBLIC_ROUTES; }
      paths.push(...statics.filter(p => typeof p === 'string' && p.startsWith('/') && !isPrivatePath(p)));
      res.set('Cache-Control', 'public, max-age=3600');
      res.type('application/xml').send(buildSitemapXml(paths, base));
    } catch (e) { next(e); }
  });

  // Oyuncu istemcisinin okuduğu, hassas olmayan alt küme (başlık şablonu).
  r.get('/api/seo', async (req, res, next) => {
    try {
      const s = await store.get();
      res.set('Cache-Control', 'public, max-age=30');
      res.json({ values: { siteTitle: s.siteTitle, titleTemplate: s.titleTemplate, indexing: s.indexing } });
    } catch (e) { next(e); }
  });

  return r;
}

/**
 * SPA fallback: index.html bellekte tutulur; etiketler HER zaman enjekte edilir —
 * marka kimliği DB SEO ayarına bağlı değildir, kayıt yoksa kiracı markası
 * (`getSiteName`) kullanılır. Marka ayarı da boşsa tarafsız geri dönüş isteğin
 * host'udur (çekirdek ürün adı taşımaz).
 *
 * `routesPath` verilirse rota tablosu (`client/dist/routes.json`, client build'i
 * sırasında `App.jsx`'ten türetilir) bir kez okunur ve `req.path` eşleştirilir:
 *   - eşleşen yol  → 200 + index.html (client-side routing, derin linklerde
 *                     yenileme çalışmaya devam eder)
 *   - eşleşmeyen yol → 404 + `X-Robots-Tag: noindex` + index.html (istemci
 *                     `pages/NotFound.jsx`'i render eder)
 * Tablo yoksa/okunamazsa **fail-open**: mevcut davranış (tüm yollar 200) sürer,
 * ilk istekte bir kez uyarı loglanır — sunucu tarafı tek başına deploy edilse bile
 * hiçbir şey kılmaz. `ROUTE_404_REPORT_ONLY=1` zorlamayı kapatıp yalnızca loglar
 * (yayına geçişte iki aşamalı dağıtımın 1. fazı).
 */
export function createSpaFallback({
  indexPath,
  routesPath = null,
  store = seoStore,
  getSiteName = async () => '',
  isReportOnly = () => process.env.ROUTE_404_REPORT_ONLY === '1',
  log = console,
}) {
  let rawPromise = null;
  const raw = () => (rawPromise ||= readFile(indexPath, 'utf8').catch(e => { rawPromise = null; throw e; }));

  // null = fail-open (her yol 200); aksi hâlde derlenmiş rota tablosu.
  let routesRead = false;
  let routes = null;
  const loadRoutes = () => {
    if (routesRead) return routes;
    routesRead = true;
    if (!routesPath) return routes;
    try {
      const compiled = compileRoutes(JSON.parse(readFileSync(routesPath, 'utf8')).patterns);
      if (compiled.length === 0) throw new Error('boş rota listesi');
      routes = compiled;
      log.log(`[route-404] ${routes.length} rota routes.json'dan yüklendi (${routesPath})`);
    } catch (e) {
      log.warn(`[route-404] routes.json okunamadı (${e.message}) — TÜM yollar 200 dönecek (fail-open)`);
    }
    return routes;
  };

  async function sendIndex(req, res) {
    let seo = {};
    try { if (await store.isConfigured()) seo = await store.get(); } catch { /* ayarsız: yalnız marka etiketleri */ }

    const html = await raw();
    const baseUrl = resolveBaseUrl(seo, req);
    // resolveBaseUrl host biçimini doğrular; biçimsiz/özel host'ta null döner.
    const hostLabel = baseUrl ? baseUrl.replace(/^[a-z]+:\/\//i, '') : '';
    const siteName = (await getSiteName().catch(() => '')) || hostLabel;

    const tags = buildSeoTags(seo, { path: req.path, baseUrl, siteName });
    res.set('Cache-Control', 'no-cache');
    res.type('html').send(injectIntoHtml(html, tags));
  }

  return async function spaFallback(req, res, next) {
    try {
      const moved = LEGACY_REDIRECTS[req.path.replace(/\/+$/, '') || '/'];
      if (moved) {
        const q = req.originalUrl.indexOf('?');
        return res.redirect(301, q === -1 ? moved : moved + req.originalUrl.slice(q));
      }
      const compiled = loadRoutes();
      if (compiled && !matchRoute(compiled, req.path)) {
        if (isReportOnly()) {
          log.warn(`[route-404] (rapor modu) manifest dışı: ${req.path}`);
        } else {
          // index.html yine gönderilir: uygulama tek sayfalık, 404 görselini
          // istemci üretir. Kanonik/SEO enjeksiyonu YAPILMAZ (404'te index
          // edilmemeli); noindex hem header'da hem sayfada (NotFound.jsx).
          res.set('X-Robots-Tag', 'noindex');
          res.set('Cache-Control', 'no-cache');
          return res.status(404).type('html').sendFile(indexPath);
        }
      }
      return await sendIndex(req, res);
    } catch (e) { next(e); }
  };
}

const BASE_DIRECTIVES = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'", "'unsafe-inline'", 'https://challenges.cloudflare.com'],
  styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
  imgSrc: ["'self'", 'data:', 'https:'],
  fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
  connectSrc: ["'self'", 'wss:'],
  frameSrc: ["'self'", 'https://*'],
  frameAncestors: ["'self'"],
  objectSrc: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"],
};

// A directive the base policy leaves out starts from the one the browser would otherwise fall back to,
// so adding a source to it never narrows what was already allowed.
const CSP_FALLBACK = { workerSrc: 'scriptSrc', mediaSrc: 'defaultSrc' };

/**
 * Temel CSP + ayarlı kimliklerin gerektirdiği alan adları + ürün modüllerinin kaynakları.
 * @param {object|null} seo SEO ayarı (analytics kimlikleri)
 * @param {Record<string, string[]>} [moduleExtras] `extensions.cspDirectives(req)` çıktısı (doğrulanmış)
 */
export function buildCspDirectives(seo, moduleExtras = {}) {
  const d = {};
  for (const [k, v] of Object.entries(BASE_DIRECTIVES)) d[k] = [...v];
  for (const extras of [seoCspExtras(seo), moduleExtras || {}]) {
    for (const [k, list] of Object.entries(extras)) {
      d[k] ??= [...(BASE_DIRECTIVES[CSP_FALLBACK[k]] ?? BASE_DIRECTIVES.defaultSrc)];
      for (const x of list) if (!d[k].includes(x)) d[k].push(x);
    }
  }
  return d;
}

const helmetOptions = csp => ({
  contentSecurityPolicy: csp,
  crossOriginEmbedderPolicy: false,
  hsts: process.env.NODE_ENV === 'production' ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  permittedCrossDomainPolicies: false,
});

/**
 * helmet middleware'i. Dev'de CSP kapalı (HMR). Prod'da tek kiracılı modda SEO
 * ayarına göre CSP istek başına seçilir; çok kiracılı (multi) modda bu katman
 * kiracı çözümlemesinden önce çalıştığı için yalnızca temel CSP başlığını yazar
 * (kiracıya özel SEO ve modül CSP kaynakları `resolveTenantHost` sonrasında
 * `createModuleCsp` içinde uygulanır). /api istekleri ek alan adı almaz.
 */
export function createSecurityHeaders({
  isProd,
  store = seoStore,
  includeSeo,
  getTenancyMode: resolveMode = getTenancyMode,
} = {}) {
  if (!isProd) return helmet(helmetOptions(false));
  const cache = new Map();
  const forSeo = seo => {
    const d = buildCspDirectives(seo);
    const key = JSON.stringify(d);
    if (!cache.has(key)) cache.set(key, helmet(helmetOptions({ directives: d })));
    return cache.get(key);
  };
  return async (req, res, next) => {
    let seo = null;
    const readSeo = includeSeo !== undefined ? Boolean(includeSeo) : resolveMode() !== 'multi';
    if (readSeo && !req.path.startsWith('/api/')) {
      try { seo = await store.get(); } catch { /* ek alan adı yok */ }
    }
    forSeo(seo)(req, res, next);
  };
}

/**
 * Cross-Origin-Opener-Policy of a page that carries product-module CSP sources. Helmet's default `same-origin`
 * cuts a popup off from its opener, and the wallet sign-in a module loads through those sources (a wallet SDK
 * popup that reports back with `postMessage`) needs that link: its vendors ask for `same-origin-allow-popups`.
 * Every other response keeps `same-origin`.
 */
export const MODULE_PAGE_OPENER_POLICY = 'same-origin-allow-popups';

/** Most distinct post-tenant policies kept compiled (one per tenant SEO/RPC combination). */
const MODULE_CSP_CACHE_LIMIT = 256;

/**
 * Post-tenant CSP middleware: applies tenant-scoped SEO analytics hosts (in multi mode, where
 * {@link createSecurityHeaders} ran before tenant resolution and set only the base policy) and
 * product-module CSP sources (`cspDirectives` manifest hook, docs/product/13-product-module-api.md).
 * Mounted after `resolveTenantHost`, inside `runWithTenant`. When neither the tenant's SEO config
 * nor an entitled module adds sources (or on `/api/*` or platform host without a tenant), the
 * response keeps the earlier base policy. Dev has no CSP, so nothing is added there.
 * A page that gets module sources is also served with COOP {@link MODULE_PAGE_OPENER_POLICY}; every other
 * response keeps helmet's `same-origin`.
 * @param {{ isProd: boolean, store?: object, moduleDirectives?: (req) => Promise<Record<string, string[]>>, getTenancyMode?: () => 'single'|'multi' }} options
 */
export function createModuleCsp({
  isProd,
  store = seoStore,
  moduleDirectives,
  getTenancyMode: resolveMode = getTenancyMode,
} = {}) {
  if (!isProd) return (req, res, next) => next();
  const cache = new Map();
  return async (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    try {
      const isMulti = resolveMode() === 'multi';
      const extras = typeof moduleDirectives === 'function' ? await moduleDirectives(req) : null;
      const hasModuleExtras = Boolean(extras && Object.keys(extras).length);
      const applyTenantSeo = isMulti && Boolean(req.tenant);
      if (!hasModuleExtras && !applyTenantSeo) return next();

      let seo = null;
      if (!isMulti || req.tenant) {
        try { seo = await store.get(); } catch { /* ek alan adı yok */ }
      }
      const hasSeoExtras = Object.keys(seoCspExtras(seo)).length > 0;
      if (!hasModuleExtras && !hasSeoExtras) return next();

      const d = buildCspDirectives(seo, extras || {});
      const key = JSON.stringify(d);
      let middleware = cache.get(key);
      if (!middleware) {
        if (cache.size >= MODULE_CSP_CACHE_LIMIT) cache.clear();
        middleware = helmet.contentSecurityPolicy({ directives: d });
        cache.set(key, middleware);
      }
      if (hasModuleExtras) res.setHeader('Cross-Origin-Opener-Policy', MODULE_PAGE_OPENER_POLICY);
      return middleware(req, res, next);
    } catch (error) { return next(error); }
  };
}
