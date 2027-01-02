import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from '../i18n';
import { useAuthStore } from '../store/authStore';
import { Icon, cx } from '../ds';
import DemoBalance from '../features/account/DemoBalance.jsx';

/**
 * Disclosure button + list of account links. Escape and outside clicks close
 * it; focus returns to the button. Logout calls the real POST /api/auth/logout
 * through the auth store.
 */
export default function AccountMenu({ user }) {
  const { t } = useTranslation();
  const logout = useAuthStore(s => s.logout);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef(null);
  const buttonRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    function onDown(e) { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); }
    function onKey(e) { if (e.key === 'Escape') { setOpen(false); buttonRef.current?.focus(); } }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  async function onLogout() {
    setBusy(true);
    try { await logout(); } catch { useAuthStore.getState().clearAuth(); }
    setBusy(false);
    setOpen(false);
    navigate('/');
  }

  const username = user?.username || t('shell.account.fallbackName');
  const links = [
    { to: '/account', icon: 'person', label: t('shell.nav.account') },
    { to: '/account?tab=wallet', icon: 'account_balance_wallet', label: t('shell.nav.wallet') },
    { to: '/account?tab=security', icon: 'shield', label: t('account.tabs.security') },
    { to: '/responsible-gaming', icon: 'health_and_safety', label: t('shell.nav.limits') },
  ];

  return (
    <div className="relative" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-controls="account-menu"
        className="flex items-center gap-2 h-10 pl-1 pr-2 rounded-ds-md border border-ds-border bg-ds-surface hover:border-ds-border-strong"
        data-testid="account-menu-button"
      >
        <span aria-hidden="true" className="grid place-items-center w-8 h-8 rounded-ds-sm bg-ds-accent-soft text-ds-accent text-sm font-semibold">
          {username.charAt(0).toUpperCase()}
        </span>
        <DemoBalance user={user} compact className="hidden sm:inline-flex" />
        <span className="ds-sr-only">{t('shell.account.menuLabel', { name: username })}</span>
        <Icon name={open ? 'expand_less' : 'expand_more'} size={18} className="text-ds-text-3" />
      </button>
      {open && (
        <div id="account-menu" className="absolute right-0 top-full mt-2 w-72 rounded-ds-lg border border-ds-border bg-ds-surface shadow-ds-2 overflow-hidden z-50">
          <div className="p-4 border-b border-ds-border">
            <p className="text-sm font-semibold text-ds-text truncate">{username}</p>
            <p className="text-xs text-ds-text-3 truncate">{user?.email}</p>
            <DemoBalance user={user} compact className="sm:hidden mt-2 !items-start" />
          </div>
          <ul className="py-1">
            {links.map(l => (
              <li key={l.to}>
                <Link to={l.to} onClick={() => setOpen(false)} className="flex items-center gap-3 h-11 px-4 text-sm text-ds-text-2 hover:text-ds-text hover:bg-ds-surface-2">
                  <Icon name={l.icon} size={20} />{l.label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="border-t border-ds-border py-1">
            <button
              type="button"
              onClick={onLogout}
              disabled={busy}
              className={cx('flex items-center gap-3 w-full h-11 px-4 text-sm text-ds-danger hover:bg-ds-danger/10 disabled:opacity-50')}
              data-testid="logout-button"
            >
              <Icon name="logout" size={20} />{t('auth.logout')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
