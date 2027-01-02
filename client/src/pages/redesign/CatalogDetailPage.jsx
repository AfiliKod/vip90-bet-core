import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from '../../i18n';
import { useModuleStore } from '../../store/moduleStore';
import { useAuthStore } from '../../store/authStore';
import {
  PageContainer, Breadcrumb, Card, Button, Icon, Skeleton, EmptyState, ErrorState, StatusMessage, ResponsiveGrid,
} from '../../ds';
import CatalogCard, { AvailabilityBadge } from '../../features/catalog/CatalogCard.jsx';
import { catalogAdapter } from '../../features/catalog/catalogAdapter.js';
import { CATEGORY_ICONS } from '../../features/catalog/catalogFixtures.js';
import { availabilityOf } from '../../features/catalog/catalogQuery.js';
import { errorMessageKey } from '../../features/apiErrors.js';
import { useAsync } from '../../features/useAsync.js';
import { moduleNameKey } from '../../features/moduleNames.js';

export default function CatalogDetailPage({ adapter = catalogAdapter }) {
  const { t } = useTranslation();
  const { slug } = useParams();
  const modules = useModuleStore(s => s.available);
  const modulesLoaded = useModuleStore(s => s.loaded);
  const user = useAuthStore(s => s.user);
  const [reloadKey, setReloadKey] = useState(0);
  const result = useAsync(`${adapter.source}:${slug}:${reloadKey}`, signal => adapter.get(slug, { signal }));
  const state = {
    status: result.status === 'ready' ? (result.data ? 'ready' : 'missing') : result.status,
    item: result.data || null,
    error: result.error,
  };

  const crumbs = [{ label: t('shell.nav.home'), to: '/' }, { label: t('shell.nav.catalog'), to: '/catalog' }];

  if (state.status === 'loading') {
    return (
      <PageContainer>
        <Breadcrumb items={[...crumbs, { label: '…' }]} label={t('ux.breadcrumb')} />
        <div className="grid gap-6 md:grid-cols-[minmax(0,320px)_1fr]" aria-busy="true">
          <Skeleton className="aspect-[4/3] rounded-ds-lg" />
          <div className="flex flex-col gap-3"><Skeleton className="h-8 w-1/2" /><Skeleton className="h-5 w-1/3" /><Skeleton className="h-24" /></div>
        </div>
      </PageContainer>
    );
  }
  if (state.status === 'error') {
    return (
      <PageContainer>
        <ErrorState title={t('ux.state.errorTitle')} description={t(errorMessageKey(state.error))} onRetry={() => setReloadKey(k => k + 1)} retryLabel={t('ux.action.retry')} />
      </PageContainer>
    );
  }
  if (state.status === 'missing') {
    return (
      <PageContainer>
        <Breadcrumb items={[...crumbs, { label: t('catalog.detail.notFoundCrumb') }]} label={t('ux.breadcrumb')} />
        <EmptyState
          headingLevel={1}
          title={t('catalog.detail.notFound')}
          description={t('catalog.detail.notFoundBody')}
          action={<Button to="/catalog" variant="secondary" size="sm" icon="arrow_back">{t('catalog.detail.back')}</Button>}
        />
      </PageContainer>
    );
  }

  const { item } = state;
  const title = t(item.titleKey);
  const status = modulesLoaded ? availabilityOf(item, modules) : 'unknown';
  const related = adapter.related(item);
  const playable = status === 'available';

  return (
    <PageContainer>
      <Breadcrumb items={[...crumbs, { label: title }]} label={t('ux.breadcrumb')} />
      <div className="grid gap-6 md:grid-cols-[minmax(0,340px)_1fr] items-start">
        <div aria-hidden="true" className="aspect-[4/3] rounded-ds-lg border border-ds-border bg-ds-surface-2 grid place-items-center">
          <Icon name={CATEGORY_ICONS[item.category] || 'games'} size={64} className="text-ds-text-3" />
        </div>
        <div className="flex flex-col gap-4 min-w-0">
          <div>
            <h1 className="text-2xl sm:text-3xl font-semibold text-ds-text">{title}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ds-text-3">
              <span>{t(`catalog.category.${item.category}`)}</span>
              <span aria-hidden="true">·</span>
              <AvailabilityBadge status={status} />
            </div>
          </div>
          <p className="text-sm sm:text-base text-ds-text-2 max-w-prose">{t(`catalog.categoryDescription.${item.category}`)}</p>

          <Card className="p-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
              <dt className="text-ds-text-3">{t('catalog.detail.module')}</dt>
              <dd className="text-ds-text">{t(moduleNameKey(item.moduleId))}</dd>
              <dt className="text-ds-text-3">{t('catalog.detail.source')}</dt>
              <dd className="text-ds-text">{t('catalog.detail.sourceDemo')}</dd>
              <dt className="text-ds-text-3">{t('catalog.detail.money')}</dt>
              <dd className="text-ds-text">{t('catalog.detail.moneyDemo')}</dd>
            </dl>
          </Card>

          {playable ? (
            <div className="flex flex-wrap gap-2">
              <Button to={user ? item.route : `/login?redirect=${encodeURIComponent(item.route)}`} icon="play_arrow">
                {user ? t('catalog.detail.open') : t('catalog.detail.loginToOpen')}
              </Button>
            </div>
          ) : (
            <StatusMessage tone="warning" title={t('catalog.detail.unavailableTitle')} live>
              {t('catalog.detail.unavailableBody')}
            </StatusMessage>
          )}
          {!playable && (
            <div>
              <Button disabled icon="block" aria-describedby="detail-unavailable-note">{t('catalog.detail.open')}</Button>
              <p id="detail-unavailable-note" className="mt-2 text-xs text-ds-text-3">{t('catalog.detail.disabledNote')}</p>
            </div>
          )}
        </div>
      </div>

      {related.length > 0 && (
        <section aria-labelledby="related-title" className="mt-12">
          <h2 id="related-title" className="text-lg font-semibold text-ds-text mb-4">{t('catalog.detail.related')}</h2>
          <ResponsiveGrid min={190}>
            {related.map(r => <CatalogCard key={r.slug} item={r} title={t(r.titleKey)} status={modulesLoaded ? availabilityOf(r, modules) : 'unknown'} />)}
          </ResponsiveGrid>
        </section>
      )}
    </PageContainer>
  );
}
