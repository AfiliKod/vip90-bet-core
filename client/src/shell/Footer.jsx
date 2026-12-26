import { Link } from 'react-router-dom';
import { useTranslation } from '../i18n';
import { Icon } from '../ds';

import { SOURCE_URL } from './shellConfig.js';

export function HelpLinks({ className }) {
  const { t } = useTranslation();
  const links = [
    { to: '/help-center', label: t('shell.footer.helpCenter') },
    { to: '/help-center#responsible', label: t('shell.footer.responsible') },
    { to: '/legal/terms', label: t('shell.footer.terms') },
    { to: '/legal/privacy', label: t('shell.footer.privacy') },
    { to: '/legal/cookies', label: t('shell.footer.cookies') },
    { to: '/legal/responsible-gaming', label: t('shell.footer.responsiblePolicy') },
  ];
  return (
    <ul className={className}>
      {links.map(l => (
        <li key={l.to}><Link to={l.to} className="text-sm text-ds-text-2 hover:text-ds-text underline-offset-4 hover:underline">{l.label}</Link></li>
      ))}
    </ul>
  );
}

export default function Footer() {
  const { t } = useTranslation();
  return (
    <footer className="mt-12 border-t border-ds-border bg-ds-surface/40" data-testid="site-footer">
      <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-8 grid gap-8 md:grid-cols-[1.4fr_1fr]">
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-grid place-items-center h-7 min-w-7 px-1.5 rounded-ds-sm border border-ds-border-strong text-xs font-semibold text-ds-text" aria-hidden="true">18+</span>
            <p className="text-sm font-semibold text-ds-text">{t('shell.footer.ageTitle')}</p>
          </div>
          <p className="text-sm text-ds-text-2 max-w-prose">{t('shell.footer.responsibleNote')}</p>
          <p className="text-sm text-ds-text-3 max-w-prose">{t('shell.footer.demoNote')}</p>
        </div>
        <nav aria-label={t('shell.footer.linksLabel')}>
          <HelpLinks className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2" />
        </nav>
      </div>
      <div className="border-t border-ds-border">
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row gap-2 sm:items-center justify-between text-xs text-ds-text-3">
          <p>{t('shell.footer.license')}</p>
          <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-ds-text underline-offset-4 hover:underline">
            <Icon name="code" size={16} />{t('shell.footer.source')}<span className="ds-sr-only"> ({t('shell.footer.newTab')})</span>
          </a>
        </div>
      </div>
    </footer>
  );
}
