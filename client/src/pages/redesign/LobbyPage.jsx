import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from '../../i18n';
import { useAuthStore } from '../../store/authStore';
import { useModuleStore } from '../../store/moduleStore';
import { useDemoEnvironment } from '../../features/demoEnvironment.js';
import {
  PageContainer, PageHeader, SectionHeader, Card, ResponsiveGrid, Button, Badge, Icon, Skeleton,
} from '../../ds';
import CatalogCard, { CatalogSkeleton } from '../../features/catalog/CatalogCard.jsx';
import { catalogAdapter } from '../../features/catalog/catalogAdapter.js';
import { availabilityOf } from '../../features/catalog/catalogQuery.js';
import ResponsibleUsePanel from '../../features/help/ResponsibleUsePanel.jsx';
import { MODULE_ORDER, moduleNameKey, PAYMENT_MODULES } from '../../features/moduleNames.js';

const PREVIEW_COUNT = 4;

function ModuleStatusList() {
  const { t } = useTranslation();
  const loaded = useModuleStore(s => s.loaded);
  const available = useModuleStore(s => s.available);
  const paymentsLocked = useDemoEnvironment(s => s.server?.paymentsLocked === true);
  const ids = useMemo(() => {
    const known = Object.keys(available);
    return [...MODULE_ORDER.filter(id => known.includes(id)), ...known.filter(id => !MODULE_ORDER.includes(id))];
  }, [available]);

  if (!loaded) {
    return <div className="flex flex-col gap-2" aria-hidden="true">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-11" />)}</div>;
  }
  if (ids.length === 0) {
    return <p className="text-sm text-ds-text-2">{t('lobby.modules.unknown')}</p>;
  }
  return (
    <ul className="divide-y divide-ds-border" data-testid="module-status-list">
      <li className="flex items-center justify-between gap-3 py-3">
        <span className="text-sm text-ds-text">{t('lobby.modules.core')}</span>
        <Badge tone="success" icon="check_circle">{t('lobby.modules.active')}</Badge>
      </li>
      {ids.map(id => {
        const locked = paymentsLocked && PAYMENT_MODULES.includes(id);
        const on = available[id] === true && !locked;
        return (
          <li key={id} className="flex items-center justify-between gap-3 py-3">
            <span className="text-sm text-ds-text">{t(moduleNameKey(id))}</span>
            {locked
              ? <Badge tone="warning" icon="lock">{t('lobby.modules.lockedDemo')}</Badge>
              : on
                ? <Badge tone="success" icon="check_circle">{t('lobby.modules.active')}</Badge>
                : <Badge tone="neutral" icon="block">{t('lobby.modules.unavailable')}</Badge>}
          </li>
        );
      })}
    </ul>
  );
}

export default function LobbyPage() {
  const { t } = useTranslation();
  const user = useAuthStore(s => s.user);
  const modules = useModuleStore(s => s.available);
  const modulesLoaded = useModuleStore(s => s.loaded);
  const [preview, setPreview] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    catalogAdapter.list({ page: 1, pageSize: PREVIEW_COUNT, getTitle: i => t(i.titleKey), signal: controller.signal })
      .then(r => setPreview(r.items))
      .catch(() => { if (!controller.signal.aborted) setPreview([]); });
    return () => controller.abort();
  }, [t]);

  return (
    <PageContainer>
      <PageHeader
        eyebrow={<Badge tone="warning" icon="info" className="mb-3">{t('lobby.eyebrow')}</Badge>}
        title={user ? t('lobby.titleUser', { name: user.username }) : t('lobby.title')}
        description={t('lobby.description')}
        actions={(
          <>
            <Button to="/catalog" icon="apps">{t('lobby.cta.catalog')}</Button>
            {user
              ? <Button to="/account" variant="secondary" icon="person">{t('lobby.cta.account')}</Button>
              : <Button to="/login?tab=register" variant="secondary" icon="person_add">{t('lobby.cta.register')}</Button>}
          </>
        )}
      />

      <div className="grid gap-4 lg:grid-cols-3 mb-10">
        {[
          { icon: 'verified_user', title: t('lobby.facts.noMoney.title'), body: t('lobby.facts.noMoney.body') },
          { icon: 'extension', title: t('lobby.facts.modules.title'), body: t('lobby.facts.modules.body') },
          { icon: 'privacy', title: t('lobby.facts.data.title'), body: t('lobby.facts.data.body') },
        ].map(f => (
          <Card key={f.title} className="p-5">
            <Icon name={f.icon} size={22} className="text-ds-accent" />
            <h2 className="mt-3 text-base font-semibold text-ds-text">{f.title}</h2>
            <p className="mt-1 text-sm text-ds-text-2">{f.body}</p>
          </Card>
        ))}
      </div>

      <section aria-labelledby="lobby-catalog" className="mb-10">
        <SectionHeader
          id="lobby-catalog"
          title={t('lobby.catalog.title')}
          description={t('lobby.catalog.description')}
          action={<Button to="/catalog" variant="ghost" size="sm" iconRight="arrow_forward">{t('lobby.catalog.all')}</Button>}
        />
        <ResponsiveGrid min={200} fit aria-busy={preview === null || !modulesLoaded}>
          {preview === null
            ? <CatalogSkeleton count={PREVIEW_COUNT} />
            : preview.map(item => (
              <CatalogCard key={item.slug} item={item} title={t(item.titleKey)} status={modulesLoaded ? availabilityOf(item, modules) : 'unknown'} />
            ))}
        </ResponsiveGrid>
      </section>

      <div className="grid gap-6 lg:grid-cols-[1fr_1.2fr] items-start">
        <Card as="section" aria-labelledby="lobby-modules" className="p-5 sm:p-6">
          <SectionHeader id="lobby-modules" title={t('lobby.modules.title')} description={t('lobby.modules.description')} />
          <ModuleStatusList />
        </Card>
        <ResponsibleUsePanel id="lobby-rg" />
      </div>
    </PageContainer>
  );
}
