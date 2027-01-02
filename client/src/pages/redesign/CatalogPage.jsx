import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from '../../i18n';
import { useModuleStore } from '../../store/moduleStore';
import {
  PageContainer, PageHeader, SearchBox, FilterChips, ResponsiveGrid, Pagination, EmptyState, ErrorState, StatusMessage, Button, Badge,
} from '../../ds';
import CatalogCard, { CatalogSkeleton } from '../../features/catalog/CatalogCard.jsx';
import { catalogAdapter } from '../../features/catalog/catalogAdapter.js';
import { availabilityOf, readCatalogParams, DEFAULT_PAGE_SIZE } from '../../features/catalog/catalogQuery.js';
import { useCatalogList, useDebouncedValue } from '../../features/catalog/useCatalog.js';
import { errorMessageKey } from '../../features/apiErrors.js';

export default function CatalogPage({ adapter = catalogAdapter }) {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const params = readCatalogParams(searchParams, adapter.categories);
  const [input, setInput] = useState(params.query);
  const debounced = useDebouncedValue(input, 250);
  const [reloadKey, setReloadKey] = useState(0);
  const searchRef = useRef(null);
  const resultsRef = useRef(null);
  const modules = useModuleStore(s => s.available);
  const modulesLoaded = useModuleStore(s => s.loaded);
  const getTitle = useCallback(item => t(item.titleKey), [t]);

  const update = useCallback((patch) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === '' || (k === 'cat' && v === 'all') || (k === 'page' && v === 1)) next.delete(k);
        else next.set(k, String(v));
      }
      next.delete('focus');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  // Debounced input → URL (resets to page 1). URL is the single source of truth.
  useEffect(() => {
    if (debounced !== params.query) update({ q: debounced.trim(), page: 1 });
  }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (searchParams.get('focus') === 'search') searchRef.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const { status, data, error } = useCatalogList(
    adapter,
    { query: params.query, category: params.category, page: params.page, pageSize: DEFAULT_PAGE_SIZE, getTitle },
    reloadKey,
  );

  const chips = useMemo(() => [
    { value: 'all', label: t('catalog.category.all'), count: data?.counts?.all },
    ...adapter.categories.map(c => ({ value: c, label: t(`catalog.category.${c}`), count: data?.counts?.[c] })),
  ], [adapter.categories, data, t]);

  const goToPage = (p) => {
    update({ page: p });
    resultsRef.current?.focus({ preventScroll: true });
    resultsRef.current?.scrollIntoView({ block: 'start' });
  };

  const total = data?.total ?? 0;
  const resultsText = status === 'ready'
    ? t(total === 1 ? 'catalog.results.one' : 'catalog.results.many', { count: total })
    : '';

  return (
    <PageContainer>
      <PageHeader
        title={t('catalog.title')}
        description={t('catalog.description')}
        eyebrow={<Badge tone="warning" icon="info" className="mb-3">{t('catalog.demoSource')}</Badge>}
      />

      <div className="flex flex-col gap-3 mb-6">
        <SearchBox
          ref={searchRef}
          id="catalog-search"
          value={input}
          onChange={setInput}
          label={t('catalog.search.label')}
          placeholder={t('catalog.search.placeholder')}
          clearLabel={t('catalog.search.clear')}
          className="max-w-xl"
        />
        <FilterChips options={chips} value={params.category} onChange={c => update({ cat: c, page: 1 })} label={t('catalog.filters.label')} />
      </div>

      {modulesLoaded && Object.values(modules).length > 0 && modules['inhouse-games'] !== true && (
        <StatusMessage tone="warning" title={t('catalog.notice.title')} className="mb-6">
          {t('catalog.notice.body')}
        </StatusMessage>
      )}

      <p className="ds-sr-only" role="status" aria-live="polite">{resultsText}</p>
      <div ref={resultsRef} tabIndex={-1} className="focus:outline-none scroll-mt-[calc(var(--shell-top)+16px)]">
        {status === 'ready' && <p className="text-sm text-ds-text-3 mb-3" aria-hidden="true">{resultsText}</p>}
        {status === 'error' ? (
          <ErrorState
            title={t('ux.state.errorTitle')}
            description={t(errorMessageKey(error))}
            onRetry={() => setReloadKey(k => k + 1)}
            retryLabel={t('ux.action.retry')}
          />
        ) : status === 'ready' && data.items.length === 0 ? (
          <EmptyState
            title={t('catalog.empty.title')}
            description={params.query ? t('catalog.empty.query', { query: params.query }) : t('catalog.empty.category')}
            action={<Button variant="secondary" size="sm" onClick={() => { setInput(''); update({ q: '', cat: 'all', page: 1 }); }}>{t('catalog.empty.reset')}</Button>}
          />
        ) : (
          <ResponsiveGrid min={190} aria-busy={status === 'loading'} data-testid="catalog-grid">
            {status === 'loading' && !data
              ? <CatalogSkeleton count={8} />
              : (data?.items || []).map(item => (
                <CatalogCard key={item.slug} item={item} title={getTitle(item)} status={modulesLoaded ? availabilityOf(item, modules) : 'unknown'} />
              ))}
          </ResponsiveGrid>
        )}
        {status === 'ready' && (
          <Pagination
            page={data.page}
            pageCount={data.pageCount}
            onChange={goToPage}
            labels={{ nav: t('ux.pagination.label'), previous: t('ux.pagination.previous'), next: t('ux.pagination.next'), page: t('ux.pagination.page') }}
          />
        )}
      </div>
    </PageContainer>
  );
}
