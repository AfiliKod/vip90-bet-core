import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from '../i18n';
import { Icon } from '../ds';
import { useDemoEnvironment, shouldShowDemoBanner, clientDemoDefault } from '../features/demoEnvironment.js';

/**
 * Persistent strip: "Demo — no real money". Shown unless both the build and
 * the server say this is not a demo/homologation environment.
 */
export default function DemoBanner() {
  const { t } = useTranslation();
  const server = useDemoEnvironment(s => s.server);
  const load = useDemoEnvironment(s => s.load);
  useEffect(() => { load(); }, [load]);
  if (!shouldShowDemoBanner({ server, clientDefault: clientDemoDefault() })) return null;
  return (
    <div
      role="region"
      aria-label={t('shell.demo.regionLabel')}
      className="h-[var(--shell-banner-h)] flex items-center justify-center gap-2 px-3 bg-ds-warning text-[rgb(var(--ds-bg))] text-xs sm:text-sm font-semibold"
      data-testid="demo-banner"
    >
      <Icon name="info" size={16} />
      <span className="truncate">{t('shell.demo.banner')}</span>
      <Link to="/help-center#demo" className="underline underline-offset-2 whitespace-nowrap hover:no-underline">{t('shell.demo.learnMore')}</Link>
    </div>
  );
}
