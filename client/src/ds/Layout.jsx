import { Link } from 'react-router-dom';
import Icon from './Icon.jsx';
import { cx } from './cx.js';

/** Page width and gutters. Every redesigned page renders inside one. */
export function PageContainer({ children, className, narrow = false, as: Tag = 'div' }) {
  return (
    <Tag className={cx('w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8', narrow ? 'max-w-3xl' : 'max-w-[1280px]', className)}>
      {children}
    </Tag>
  );
}

export function PageHeader({ title, description, actions, eyebrow }) {
  return (
    <header className="flex flex-col sm:flex-row sm:items-end gap-4 mb-6 sm:mb-8">
      <div className="min-w-0 flex-1">
        {eyebrow}
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-ds-text">{title}</h1>
        {description && <p className="mt-2 max-w-2xl text-sm sm:text-base text-ds-text-2">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function SectionHeader({ title, description, action, id, level = 2 }) {
  const H = `h${level}`;
  return (
    <div className="flex items-end justify-between gap-4 mb-4">
      <div className="min-w-0">
        <H id={id} className="text-lg font-semibold text-ds-text">{title}</H>
        {description && <p className="mt-1 text-sm text-ds-text-3">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function Card({ children, className, as: Tag = 'div', ...rest }) {
  return <Tag className={cx('rounded-ds-lg bg-ds-surface border border-ds-border', className)} {...rest}>{children}</Tag>;
}

/**
 * Auto-fill grid: columns follow the available width, not breakpoints.
 * `twoUp` keeps at least two columns on narrow phones (cards stay scannable).
 * `fit` stretches a short row instead of leaving empty tracks.
 */
export function ResponsiveGrid({ children, min = 180, fit = false, twoUp = true, gap = 'gap-3 sm:gap-4', className, as: Tag = 'div', ...rest }) {
  const mode = fit ? 'auto-fit' : 'auto-fill';
  const floor = twoUp ? 'calc(50% - 8px)' : '100%';
  return (
    <Tag className={cx('grid', gap, className)} style={{ gridTemplateColumns: `repeat(${mode}, minmax(min(${min}px, ${floor}), 1fr))` }} {...rest}>
      {children}
    </Tag>
  );
}

export function Breadcrumb({ items, label }) {
  return (
    <nav aria-label={label} className="mb-4">
      <ol className="flex flex-wrap items-center gap-1 text-sm text-ds-text-3">
        {items.map((item, i) => {
          const last = i === items.length - 1;
          return (
            <li key={item.label} className="inline-flex items-center gap-1 min-w-0">
              {last || !item.to
                ? <span aria-current={last ? 'page' : undefined} className={cx('truncate', last && 'text-ds-text-2')}>{item.label}</span>
                : <Link to={item.to} className="hover:text-ds-text underline-offset-4 hover:underline">{item.label}</Link>}
              {!last && <Icon name="chevron_right" size={16} />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
