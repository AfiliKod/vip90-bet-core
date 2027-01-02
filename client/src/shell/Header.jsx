import { Link } from 'react-router-dom';
import { useTranslation } from '../i18n';
import { useBrandingStore } from '../store/brandingStore';
import { Button, IconButton, Icon } from '../ds';
import LanguageSelect from './LanguageSelect.jsx';
import AccountMenu from './AccountMenu.jsx';

/** Neutral wordmark: operator logo/name from GET /api/branding, else a generic label. */
function Brand() {
  const { t } = useTranslation();
  const { siteName, logo } = useBrandingStore();
  const name = siteName && siteName !== 'localhost' ? siteName : t('shell.brand.placeholder');
  return (
    <Link to="/" className="flex items-center gap-2 min-w-0 shrink" aria-label={t('shell.brand.home', { name })}>
      {logo
        ? <img src={logo} alt="" className="h-8 w-auto max-w-[140px] object-contain" />
        : <span aria-hidden="true" className="grid place-items-center w-8 h-8 rounded-ds-sm bg-ds-accent text-ds-on-accent"><Icon name="layers" size={20} /></span>}
      <span className="hidden sm:block text-base font-semibold text-ds-text truncate">{name}</span>
    </Link>
  );
}

export default function Header({ user, onOpenMenu, menuOpen }) {
  const { t } = useTranslation();
  return (
    <header className="h-[var(--shell-header-h)] flex items-center gap-2 sm:gap-3 px-3 sm:px-4 bg-ds-bg/95 backdrop-blur-sm border-b border-ds-border">
      <IconButton
        icon="menu"
        label={t('shell.nav.openMenu')}
        className="hidden sm:inline-flex md:hidden"
        onClick={onOpenMenu}
        aria-expanded={menuOpen}
        aria-controls="shell-drawer"
      />
      <Brand />
      <div className="flex-1" />
      <Link
        to="/catalog?focus=search"
        className="hidden md:flex items-center gap-2 h-9 w-56 lg:w-72 px-3 rounded-ds-sm border border-ds-border bg-ds-surface text-sm text-ds-text-3 hover:border-ds-border-strong hover:text-ds-text-2"
      >
        <Icon name="search" size={18} />
        <span className="truncate">{t('shell.search.placeholder')}</span>
      </Link>
      <LanguageSelect />
      {user ? (
        <AccountMenu user={user} />
      ) : (
        <div className="flex items-center gap-2">
          <Button to="/login" variant="ghost" size="sm" className="hidden sm:inline-flex">{t('auth.login')}</Button>
          <Button to="/login?tab=register" size="sm">{t('auth.register')}</Button>
        </div>
      )}
    </header>
  );
}
