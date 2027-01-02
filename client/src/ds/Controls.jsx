import { forwardRef } from 'react';
import Icon from './Icon.jsx';
import { IconButton } from './Button.jsx';
import { cx } from './cx.js';
import { paginationRange } from './pagination.js';

/**
 * Search field with a visible label (can be visually hidden), a clear button
 * and `type="search"`. The caller debounces and cancels requests.
 */
export const SearchBox = forwardRef(function SearchBox(
  { value, onChange, label, placeholder, clearLabel, hideLabel = true, id = 'search', className, ...rest },
  ref,
) {
  return (
    <div className={cx('relative', className)}>
      <label htmlFor={id} className={hideLabel ? 'ds-sr-only' : 'block mb-1.5 text-sm font-semibold text-ds-text'}>{label}</label>
      <Icon name="search" size={20} className="absolute left-3 top-1/2 -translate-y-1/2 text-ds-text-3 pointer-events-none" />
      <input
        ref={ref}
        id={id}
        type="search"
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        className="w-full h-11 pl-10 pr-11 rounded-ds-md bg-ds-bg text-ds-text placeholder:text-ds-text-3 border border-ds-border hover:border-ds-border-strong focus:border-ds-focus focus:outline-none [&::-webkit-search-cancel-button]:hidden"
        {...rest}
      />
      {value && (
        <IconButton icon="close" label={clearLabel} size="sm" className="absolute right-1 top-1/2 -translate-y-1/2" onClick={() => onChange('')} />
      )}
    </div>
  );
});

/**
 * Single-choice filter chips (radio semantics via aria-pressed buttons in a
 * labelled group). Each chip can show a count.
 */
export function FilterChips({ options, value, onChange, label }) {
  return (
    <div role="group" aria-label={label} className="flex gap-2 overflow-x-auto no-scrollbar py-1 -mx-1 px-1">
      {options.map(o => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={cx(
              'inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full border text-sm font-semibold whitespace-nowrap transition-colors',
              active
                ? 'bg-ds-accent-soft border-ds-accent/60 text-ds-text'
                : 'bg-ds-surface border-ds-border text-ds-text-2 hover:text-ds-text hover:border-ds-border-strong',
            )}
          >
            {active && <Icon name="check" size={16} />}
            {o.label}
            {typeof o.count === 'number' && <span className="text-xs text-ds-text-3 tabular-nums">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Numbered pagination with previous/next. `labels` carries translated text. */
export function Pagination({ page, pageCount, onChange, labels }) {
  if (pageCount <= 1) return null;
  const pages = paginationRange(page, pageCount);
  return (
    <nav aria-label={labels.nav} className="flex items-center justify-center gap-1 mt-8">
      <IconButton icon="chevron_left" label={labels.previous} variant="secondary" size="sm" disabled={page <= 1} onClick={() => onChange(page - 1)} />
      {pages.map((p, i) => p === '…'
        ? <span key={`gap${i}`} className="w-9 text-center text-ds-text-3" aria-hidden="true">…</span>
        : (
          <button
            key={p}
            type="button"
            aria-label={labels.page.replace('{page}', String(p))}
            aria-current={p === page ? 'page' : undefined}
            onClick={() => onChange(p)}
            className={cx(
              'w-9 h-9 rounded-ds-sm text-sm font-semibold tabular-nums transition-colors',
              p === page ? 'bg-ds-accent text-ds-on-accent' : 'text-ds-text-2 hover:bg-ds-surface-2 hover:text-ds-text',
            )}
          >{p}</button>
        ))}
      <IconButton icon="chevron_right" label={labels.next} variant="secondary" size="sm" disabled={page >= pageCount} onClick={() => onChange(page + 1)} />
    </nav>
  );
}
