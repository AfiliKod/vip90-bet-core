/** Build-time module contributions. Providers are wrap(element) functions, outermost first. */
export function createClientExtensionRegistry({ registerDictionary = () => {}, registerFeatures = () => {} } = {}) {
  const modules = new Map();
  return {
    register(manifest) {
      if (!manifest || !/^[a-z0-9][a-z0-9-]*$/.test(manifest.key)) throw new TypeError('Invalid extension key');
      if (modules.has(manifest.key)) throw new Error(`Duplicate extension: ${manifest.key}`);
      for (const provider of manifest.providers || []) {
        if (typeof provider !== 'function') throw new TypeError('Invalid provider');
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
    keys: () => [...modules.keys()],
  };
}
