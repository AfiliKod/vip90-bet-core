import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from '../../i18n';
import { useAuthStore } from '../../store/authStore';
import { PageContainer, PageHeader, Card, Icon, Button } from '../../ds';
import ResponsibleUsePanel from '../../features/help/ResponsibleUsePanel.jsx';
import { HelpLinks } from '../../shell/Footer.jsx';

const FAQ = ['money', 'balance', 'games', 'account', 'data', 'language'];

export default function HelpCenterPage() {
  const { t } = useTranslation();
  const { hash } = useLocation();
  const user = useAuthStore(s => s.user);

  // In-page anchors (#demo, #responsible) after client-side navigation.
  useEffect(() => {
    if (!hash) return;
    const el = document.getElementById(hash.slice(1));
    if (el) { el.scrollIntoView({ block: 'start' }); el.focus?.({ preventScroll: true }); }
  }, [hash]);

  return (
    <PageContainer>
      <PageHeader title={t('help.title')} description={t('help.description')} />
      <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr] items-start">
        <div className="flex flex-col gap-6 min-w-0">
          <Card as="section" id="demo" tabIndex={-1} aria-labelledby="help-demo" className="p-5 sm:p-6 scroll-mt-[calc(var(--shell-top)+16px)] focus:outline-none">
            <div className="flex items-center gap-2 text-ds-warning"><Icon name="info" size={20} /><span className="text-sm font-semibold">{t('shell.demo.banner')}</span></div>
            <h2 id="help-demo" className="mt-2 text-lg font-semibold text-ds-text">{t('help.demo.title')}</h2>
            <ul className="mt-3 flex flex-col gap-2 text-sm text-ds-text-2 list-disc pl-5">
              <li>{t('help.demo.point1')}</li>
              <li>{t('help.demo.point2')}</li>
              <li>{t('help.demo.point3')}</li>
              <li>{t('help.demo.point4')}</li>
            </ul>
          </Card>

          <section aria-labelledby="help-faq">
            <h2 id="help-faq" className="text-lg font-semibold text-ds-text mb-3">{t('help.faq.title')}</h2>
            <div className="flex flex-col gap-2">
              {FAQ.map(id => (
                <details key={id} className="group rounded-ds-md border border-ds-border bg-ds-surface open:bg-ds-surface-2/40">
                  <summary className="flex items-center justify-between gap-3 cursor-pointer list-none min-h-12 px-4 py-3 text-sm font-semibold text-ds-text [&::-webkit-details-marker]:hidden">
                    {t(`help.faq.${id}.q`)}
                    <Icon name="expand_more" size={20} className="text-ds-text-3 transition-transform group-open:rotate-180" />
                  </summary>
                  <p className="px-4 pb-4 text-sm text-ds-text-2">{t(`help.faq.${id}.a`)}</p>
                </details>
              ))}
            </div>
          </section>

          <div id="responsible" tabIndex={-1} className="scroll-mt-[calc(var(--shell-top)+16px)] focus:outline-none">
            <ResponsibleUsePanel id="help-rg" />
          </div>
        </div>

        <aside className="flex flex-col gap-6" aria-label={t('help.aside')}>
          <Card className="p-5">
            <h2 className="text-base font-semibold text-ds-text">{t('help.contact.title')}</h2>
            <p className="mt-1 text-sm text-ds-text-2">{user ? t('help.contact.bodyUser') : t('help.contact.bodyGuest')}</p>
            <Button to={user ? '/help' : '/login?redirect=%2Fhelp'} variant="secondary" size="sm" className="mt-4" icon="support_agent">
              {user ? t('help.contact.open') : t('auth.login')}
            </Button>
          </Card>
          <Card className="p-5">
            <h2 className="text-base font-semibold text-ds-text mb-3">{t('help.legal.title')}</h2>
            <HelpLinks className="flex flex-col gap-2" />
          </Card>
          <Card className="p-5">
            <h2 className="text-base font-semibold text-ds-text">{t('help.source.title')}</h2>
            <p className="mt-1 text-sm text-ds-text-2">{t('help.source.body')}</p>
            <Link to="/catalog" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-ds-accent hover:underline underline-offset-4">
              {t('help.source.catalog')}<Icon name="arrow_forward" size={16} />
            </Link>
          </Card>
        </aside>
      </div>
    </PageContainer>
  );
}
