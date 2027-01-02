import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from '../i18n';
import { Icon, Badge, cx } from '../ds';
import { isNavActive } from './navModel.js';

/**
 * Navigation list used in the persistent sidebar (normal / compact) and in
 * the mobile drawer. In compact mode labels become tooltips and stay as the
 * accessible name.
 */
export function NavList({ sections, compact = false, onNavigate }) {
  const { t } = useTranslation();
  const location = useLocation();
  return (
    <div className="flex flex-col gap-5 py-4">
      {sections.map(section => (
        <div key={section.id} className="flex flex-col gap-1">
          {compact
            ? <span className="ds-sr-only">{t(section.labelKey)}</span>
            : <p className="px-5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-ds-text-3">{t(section.labelKey)}</p>}
          <ul className="flex flex-col gap-0.5 px-2">
            {section.items.map(item => {
              const active = isNavActive(item, location);
              const label = t(item.labelKey);
              return (
                <li key={item.id}>
                  <Link
                    to={item.to}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    title={compact ? label : undefined}
                    aria-label={compact ? (item.unavailable ? `${label} — ${t('catalog.status.unavailable')}` : label) : undefined}
                    className={cx(
                      'relative flex items-center gap-3 h-11 rounded-ds-md transition-colors',
                      compact ? 'justify-center px-0' : 'px-3',
                      active ? 'bg-ds-surface-2 text-ds-text' : 'text-ds-text-2 hover:text-ds-text hover:bg-ds-surface-2/60',
                    )}
                  >
                    {active && <span aria-hidden="true" className="absolute left-0 top-2 bottom-2 w-1 rounded-r bg-ds-accent" />}
                    <Icon name={item.icon} size={22} className={active ? 'text-ds-accent' : undefined} />
                    {!compact && <span className="flex-1 truncate text-sm font-semibold">{label}</span>}
                    {!compact && item.unavailable && <Badge tone="neutral" className="!h-5 !px-1.5 !text-[10px]">{t('shell.nav.unavailableShort')}</Badge>}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

export default function SideNav({ sections, compact, onToggleCompact }) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t('shell.nav.label')}
      className={cx(
        'hidden md:flex fixed left-0 bottom-0 z-30 flex-col bg-ds-surface border-r border-ds-border transition-[width] duration-150',
        'top-[var(--shell-top)]',
        compact ? 'w-[var(--shell-nav-w-compact)]' : 'w-[var(--shell-nav-w-compact)] lg:w-[var(--shell-nav-w)]',
      )}
      data-testid="sidenav"
    >
      <div className="flex-1 overflow-y-auto overflow-x-hidden">
        {/* Tablet (md) is always compact; desktop follows the user's choice. */}
        <div className="lg:hidden"><NavList sections={sections} compact /></div>
        <div className="hidden lg:block"><NavList sections={sections} compact={compact} /></div>
      </div>
      <div className="hidden lg:flex border-t border-ds-border p-2">
        <button
          type="button"
          onClick={onToggleCompact}
          aria-pressed={compact}
          className={cx('flex items-center gap-3 h-10 w-full rounded-ds-md text-sm font-semibold text-ds-text-3 hover:text-ds-text hover:bg-ds-surface-2', compact ? 'justify-center' : 'px-3')}
        >
          <Icon name={compact ? 'chevron_right' : 'chevron_left'} size={20} />
          <span className={compact ? 'ds-sr-only' : ''}>{t(compact ? 'shell.nav.expand' : 'shell.nav.collapse')}</span>
        </button>
      </div>
    </nav>
  );
}
