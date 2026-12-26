/**
 * Navigation model shared by SideNav, the mobile drawer and MobileNav.
 *
 * Module-backed entries keep their existing routes (compatibility) and carry
 * `moduleId`: when GET /api/modules reports the module unavailable the entry
 * stays visible but is labelled "unavailable" — the route itself renders the
 * existing ModuleGate notice, and the server still answers 503. Promotions and
 * tournaments (incentive features) are deliberately not linked in the demo.
 * `adminOnly` only hides a link; the server enforces staff permissions.
 */
export const NAV_SECTIONS = Object.freeze([
  {
    id: 'explore',
    labelKey: 'shell.nav.section.explore',
    items: [
      { id: 'home', to: '/', icon: 'home', labelKey: 'shell.nav.home', end: true },
      { id: 'catalog', to: '/catalog', icon: 'apps', labelKey: 'shell.nav.catalog' },
      { id: 'casino', to: '/casino', icon: 'casino', labelKey: 'shell.nav.casino', moduleId: 'casino-content' },
      { id: 'sports', to: '/sports-betting', icon: 'sports_soccer', labelKey: 'shell.nav.sports', moduleId: 'betting' },
    ],
  },
  {
    id: 'account',
    labelKey: 'shell.nav.section.account',
    authOnly: true,
    items: [
      { id: 'account', to: '/account', icon: 'person', labelKey: 'shell.nav.account', end: true },
      { id: 'wallet', to: '/account?tab=wallet', icon: 'account_balance_wallet', labelKey: 'shell.nav.wallet' },
      { id: 'limits', to: '/responsible-gaming', icon: 'health_and_safety', labelKey: 'shell.nav.limits' },
    ],
  },
  {
    id: 'support',
    labelKey: 'shell.nav.section.support',
    items: [
      { id: 'help', to: '/help-center', icon: 'support', labelKey: 'shell.nav.help' },
      { id: 'admin', to: '/admin', icon: 'admin_panel_settings', labelKey: 'shell.nav.admin', adminOnly: true },
    ],
  },
]);

/** Sections and items visible for a viewer, with module availability attached. */
export function buildNav({ user, modules } = {}) {
  const isAuthed = Boolean(user);
  const isAdmin = user?.role === 'admin';
  return NAV_SECTIONS
    .filter(s => !s.authOnly || isAuthed)
    .map(s => ({
      ...s,
      items: s.items
        .filter(i => !i.adminOnly || isAdmin)
        .map(i => ({ ...i, unavailable: Boolean(i.moduleId) && modules?.[i.moduleId] === false })),
    }))
    .filter(s => s.items.length > 0);
}

/** Active-state rule shared by every nav: exact for `end`, prefix otherwise, query-aware. */
export function isNavActive(item, { pathname, search = '' }) {
  const [path, query] = item.to.split('?');
  if (query) {
    const want = new URLSearchParams(query);
    const have = new URLSearchParams(search);
    return pathname === path && [...want].every(([k, v]) => have.get(k) === v);
  }
  if (item.end) {
    if (pathname !== path) return false;
    // "/account" is not active while a query-specific sibling (wallet tab) is.
    return !(path === '/account' && new URLSearchParams(search).get('tab') === 'wallet');
  }
  return pathname === path || pathname.startsWith(`${path}/`);
}

export const SIDENAV_STORAGE_KEY = 'shell.sidenav.compact';

/** Admin keeps its own shell (AdminLayout); the player shell stays out of it. */
export function isPlayerPath(pathname) {
  return !String(pathname || '').startsWith('/admin');
}
