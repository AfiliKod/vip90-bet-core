import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from '../i18n';
import { Icon, cx } from '../ds';
import { isNavActive } from './navModel.js';

/**
 * Bottom bar for phones: four destinations + the menu drawer. Sits above the
 * home indicator (safe-area padding); the page reserves the same space so the
 * bar never covers content.
 */
export default function MobileNav({ user, onOpenMenu, menuOpen }) {
  const { t } = useTranslation();
  const location = useLocation();
  const items = [
    { id: 'home', to: '/', icon: 'home', labelKey: 'shell.nav.home', end: true },
    { id: 'catalog', to: '/catalog', icon: 'apps', labelKey: 'shell.nav.catalog' },
    { id: 'help', to: '/help-center', icon: 'support', labelKey: 'shell.nav.helpShort' },
    user
      ? { id: 'account', to: '/account', icon: 'person', labelKey: 'shell.nav.account' }
      : { id: 'login', to: '/login', icon: 'login', labelKey: 'auth.login' },
  ];
  return (
    <nav
      aria-label={t('shell.nav.mobileLabel')}
      className="md:hidden fixed inset-x-0 bottom-0 z-40 bg-ds-surface border-t border-ds-border"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      data-testid="mobile-nav"
    >
      <ul className="grid grid-cols-5 h-[var(--shell-mobile-nav-h)]">
        {items.map(item => {
          const active = item.id !== 'login' && isNavActive(item, location);
          return (
            <li key={item.id}>
              <Link
                to={item.to}
                aria-current={active ? 'page' : undefined}
                className={cx('flex flex-col items-center justify-center gap-0.5 h-full text-[11px] font-semibold', active ? 'text-ds-accent' : 'text-ds-text-3 hover:text-ds-text')}
              >
                <Icon name={item.icon} size={22} />
                <span className="truncate max-w-full px-1">{t(item.labelKey)}</span>
              </Link>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            onClick={onOpenMenu}
            aria-expanded={menuOpen}
            aria-controls="shell-drawer"
            className="flex flex-col items-center justify-center gap-0.5 w-full h-full text-[11px] font-semibold text-ds-text-3 hover:text-ds-text"
          >
            <Icon name="menu" size={22} />
            <span>{t('shell.nav.menu')}</span>
          </button>
        </li>
      </ul>
    </nav>
  );
}
