/**
 * Build-time module contributions. Providers are wrap(element) functions, outermost first.
 * `gameRoute(slug, mode)` (optional) answers where an in-house game entry leads for this tenant's
 * product mode (store/productMode.js), or null to keep CORE's `/games/<slug>`.
 */
export function createClientExtensionRegistry({ registerDictionary = () => {}, registerFeatures = () => {} } = {}) {
  const modules = new Map();
  return {
    register(manifest) {
      if (!manifest || !/^[a-z0-9][a-z0-9-]*$/.test(manifest.key)) throw new TypeError('Invalid extension key');
      if (modules.has(manifest.key)) throw new Error(`Duplicate extension: ${manifest.key}`);
      for (const provider of manifest.providers || []) {
        if (typeof provider !== 'function') throw new TypeError('Invalid provider');
      }
      if (manifest.gameRoute !== undefined && typeof manifest.gameRoute !== 'function') {
        throw new TypeError('Invalid gameRoute');
      }
      for (const group of manifest.routeGroups || []) {
        if (!group.path?.startsWith('/') || group.path === '/' || group.path === '*') {
          throw new TypeError('Extension routes require their own absolute prefix');
        }
        if ([...modules.values()].some(m => m.routeGroups?.some(g => g.path === group.path))) {
          throw new Error(`Duplicate extension route: ${group.path}`);
        }
      }
      modules.set(manifest.key, manifest);
      registerFeatures(manifest.custodialFeatures || {});
      for (const [locale, entries] of Object.entries(manifest.dictionaries || {})) registerDictionary(locale, entries);
    },
    wrapApp(element) {
      return [...modules.values()].flatMap(m => m.providers || []).reduceRight((child, wrap) => wrap(child), element);
    },
    routeGroups: () => [...modules.values()].flatMap(m => m.routeGroups || []),
    hideSiteChrome(pathname) {
      return this.routeGroups().some(group => group.hideSiteChrome && (
        pathname === group.path.replace(/\/\*$/, '') || pathname.startsWith(`${group.path.replace(/\/\*$/, '')}/`)
      ));
    },
    isNavVisible(item, mode) {
      return [...modules.values()].every(m => (m.navPredicates || []).every(predicate => predicate(item, mode)));
    },
    /** True when an installed module may move in-house game entries; their target then waits for the mode. */
    hasGameRoutes: () => [...modules.values()].some(m => m.gameRoute),
    /** The one place an in-house game slug becomes a link target: a module's absolute path, else `/games/<slug>`. */
    gamePath(slug, mode) {
      for (const m of modules.values()) {
        const path = m.gameRoute?.(slug, mode);
        if (typeof path === 'string' && path.startsWith('/') && !path.startsWith('//')) return path;
      }
      return `/games/${slug}`;
    },
    keys: () => [...modules.keys()],
  };
}
