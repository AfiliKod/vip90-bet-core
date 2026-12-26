import { Link } from 'react-router-dom';
import { useTranslation } from '../../i18n';
import { Card, Icon } from '../../ds';

/**
 * Responsible-use resources. Links to the real limit tools (deposit, loss,
 * wager and session limits, cool-off, self-exclusion — /responsible-gaming,
 * backed by /api/responsible-gaming) and to the policy page.
 */
export default function ResponsibleUsePanel({ headingLevel = 2, id }) {
  const { t } = useTranslation();
  const H = `h${headingLevel}`;
  const tools = [
    { icon: 'tune', title: t('rg.panel.limits.title'), body: t('rg.panel.limits.body') },
    { icon: 'pause', title: t('rg.panel.pause.title'), body: t('rg.panel.pause.body') },
    { icon: 'block', title: t('rg.panel.exclusion.title'), body: t('rg.panel.exclusion.body') },
  ];
  return (
    <Card as="section" aria-labelledby={id ? `${id}-title` : undefined} className="p-5 sm:p-6" id={id}>
      <div className="flex items-start gap-3">
        <span className="grid place-items-center w-10 h-10 rounded-ds-md bg-ds-accent-soft text-ds-accent shrink-0" aria-hidden="true">
          <Icon name="health_and_safety" size={22} />
        </span>
        <div className="min-w-0">
          <H id={id ? `${id}-title` : undefined} className="text-lg font-semibold text-ds-text">{t('rg.panel.title')}</H>
          <p className="mt-1 text-sm text-ds-text-2 max-w-prose">{t('rg.panel.intro')}</p>
        </div>
      </div>
      <ul className="mt-5 grid gap-3 sm:grid-cols-3">
        {tools.map(tool => (
          <li key={tool.title} className="rounded-ds-md border border-ds-border bg-ds-bg/40 p-4">
            <Icon name={tool.icon} size={20} className="text-ds-text-2" />
            <p className="mt-2 text-sm font-semibold text-ds-text">{tool.title}</p>
            <p className="mt-1 text-sm text-ds-text-2">{tool.body}</p>
          </li>
        ))}
      </ul>
      <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <Link to="/responsible-gaming" className="inline-flex items-center gap-1 font-semibold text-ds-accent hover:underline underline-offset-4">
          {t('rg.panel.openTools')}<Icon name="arrow_forward" size={16} />
        </Link>
        <Link to="/legal/responsible-gaming" className="text-ds-text-2 hover:text-ds-text hover:underline underline-offset-4">{t('rg.panel.policy')}</Link>
      </div>
    </Card>
  );
}
