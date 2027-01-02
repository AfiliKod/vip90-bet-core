import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from '../i18n';
import { useAuthStore } from '../store/authStore';
import { useModuleStore } from '../store/moduleStore';
import { Drawer, cx } from '../ds';
import DemoBanner from './DemoBanner.jsx';
import Header from './Header.jsx';
import SideNav, { NavList } from './SideNav.jsx';
import MobileNav from './MobileNav.jsx';
import LanguageSelect from './LanguageSelect.jsx';
import { extensions } from '../extensions/index.js';
import { buildNav, isPlayerPath, SIDENAV_STORAGE_KEY } from './navModel.js';

// Player routes get the chrome unless an extension route group hides it.
function showsChrome(pathname) {
  return isPlayerPath(pathname) && !extensions.hideSiteChrome(pathname);
}

function readCompact() {
  try { return localStorage.getItem(SIDENAV_STORAGE_KEY) === '1'; } catch { return false; }
}


/**
 * Player chrome: skip link, demo banner + header (sticky), side navigation
 * (desktop: normal/compact; tablet: compact), bottom bar + drawer on phones.
 * Rendered once in App.jsx; route content goes in <ShellMain>.
 */
export function SiteChrome() {
  const { t, locale } = useTranslation();
  const { pathname } = useLocation();
  const user = useAuthStore(s => s.user);
  const modules = useModuleStore(s => s.available);
  const [compact, setCompact] = useState(readCompact);
  // Open state is tied to the path it was opened on: any navigation closes it.
  const [menuPath, setMenuPath] = useState(null);
  const menuOpen = menuPath === pathname;
  const setMenuOpen = useCallback(open => setMenuPath(open ? pathname : null), [pathname]);
  const sections = useMemo(() => buildNav({ user, modules }), [user, modules]);

  useEffect(() => { document.documentElement.dataset.shellCompact = compact ? '1' : '0'; }, [compact]);
  // Screen readers pick pronunciation from <html lang> (WCAG 3.1.1).
  useEffect(() => { document.documentElement.lang = locale === 'pt' ? 'pt-BR' : locale; }, [locale]);

  const toggleCompact = useCallback(() => {
    setCompact(c => {
      const next = !c;
      try { localStorage.setItem(SIDENAV_STORAGE_KEY, next ? '1' : '0'); } catch { /* private mode */ }
      return next;
    });
  }, []);

  if (!showsChrome(pathname)) return null;
  return (
    <>
      <a href="#main" className="ds-skip-link">{t('shell.skipToContent')}</a>
      <div className="sticky top-0 z-40">
        <DemoBanner />
        <Header user={user} onOpenMenu={() => setMenuOpen(true)} menuOpen={menuOpen} />
      </div>
      <SideNav sections={sections} compact={compact} onToggleCompact={toggleCompact} />
      <MobileNav user={user} onOpenMenu={() => setMenuOpen(true)} menuOpen={menuOpen} />
      <Drawer open={menuOpen} onClose={() => setMenuOpen(false)} title={t('shell.nav.menu')} id="shell-drawer">
        <NavList sections={sections} onNavigate={() => setMenuOpen(false)} />
        <div className="px-5 pb-6 sm:hidden"><LanguageSelect id="drawer-language" /></div>
      </Drawer>
    </>
  );
}

/**
 * Offsets route content for the side navigation and the bottom bar, scrolls
 * to the top on navigation and moves focus to <main> so screen readers
 * announce the new page (not on the first load).
 */
export function ShellMain({ children }) {
  const { pathname } = useLocation();
  const ref = useRef(null);
  const first = useRef(true);
  const player = showsChrome(pathname);

  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!player) return;
    window.scrollTo(0, 0);
    ref.current?.focus({ preventScroll: true });
  }, [pathname, player]);

  if (!player) return children;
  return (
    <main
      id="main"
      ref={ref}
      tabIndex={-1}
      className={cx(
        'min-h-[calc(100dvh-var(--shell-top))] focus:outline-none',
        'pb-[calc(var(--shell-mobile-nav-h)+env(safe-area-inset-bottom))] md:pb-0',
        'md:pl-[var(--shell-nav-w-compact)] lg:pl-[var(--shell-nav-w)] shell-main',
      )}
    >
      {children}
    </main>
  );
}
