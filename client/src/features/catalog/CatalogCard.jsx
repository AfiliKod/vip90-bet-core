import { Link } from 'react-router-dom';
import { useTranslation } from '../../i18n';
import { Badge, Icon, Skeleton, cx } from '../../ds';
import { CATEGORY_ICONS } from './catalogFixtures.js';

export function AvailabilityBadge({ status }) {
  const { t } = useTranslation();
  if (status === 'available') return <Badge tone="success" icon="check_circle">{t('catalog.status.available')}</Badge>;
  if (status === 'unavailable') return <Badge tone="warning" icon="block">{t('catalog.status.unavailable')}</Badge>;
  return <Badge tone="neutral" icon="info">{t('catalog.status.unknown')}</Badge>;
}

/**
 * Neutral artwork: category glyph + monogram on a token surface. Used when
 * an item has no licensed image (always, in the demo). No third-party art.
 */
function Placeholder({ title, category }) {
  return (
    <div aria-hidden="true" className="relative h-full w-full grid place-items-center bg-ds-surface-2 overflow-hidden">
      <div className="absolute inset-0 opacity-[0.07]" style={{ backgroundImage: 'radial-gradient(rgb(var(--ds-text)) 1px, transparent 1px)', backgroundSize: '14px 14px' }} />
      <Icon name={CATEGORY_ICONS[category] || 'games'} size={40} className="text-ds-text-3" />
      <span className="absolute bottom-2 right-3 text-3xl font-semibold text-ds-text/10 select-none">{title.slice(0, 2).toUpperCase()}</span>
    </div>
  );
}

/**
 * Catalog item card. Receives structured data, tolerates a missing image and
 * always shows availability as text + icon. The whole card is one link to the
 * detail page (never straight to a game or an external site).
 */
export default function CatalogCard({ item, title, status, image }) {
  const { t } = useTranslation();
  return (
    <Link
      to={`/catalog/${item.slug}`}
      className="group flex flex-col rounded-ds-lg bg-ds-surface border border-ds-border overflow-hidden transition-colors hover:border-ds-border-strong hover:bg-ds-surface-2/60"
    >
      <div className="aspect-[4/3]">
        {image
          ? <img src={image.src} alt="" width={image.width} height={image.height} loading="lazy" decoding="async" className="h-full w-full object-cover" />
          : <Placeholder title={title} category={item.category} />}
      </div>
      <div className="flex flex-col gap-2 p-3">
        <h3 className="text-sm font-semibold text-ds-text truncate group-hover:underline underline-offset-4">{title}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ds-text-3">{t(`catalog.category.${item.category}`)}</span>
          <span aria-hidden="true" className="text-ds-text-3">·</span>
          <AvailabilityBadge status={status} />
        </div>
      </div>
    </Link>
  );
}

export function CatalogSkeleton({ count = 8 }) {
  return Array.from({ length: count }, (_, i) => (
    <div key={i} aria-hidden="true" className={cx('rounded-ds-lg border border-ds-border overflow-hidden bg-ds-surface')}>
      <Skeleton className="aspect-[4/3] rounded-none" />
      <div className="p-3 flex flex-col gap-2">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-5 w-1/2" />
      </div>
    </div>
  ));
}
