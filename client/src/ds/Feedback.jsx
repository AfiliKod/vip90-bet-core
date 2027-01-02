import Icon from './Icon.jsx';
import Button from './Button.jsx';
import { cx } from './cx.js';

const TONES = {
  neutral: { cls: 'bg-ds-surface-2 text-ds-text-2 border-ds-border', icon: 'info' },
  info: { cls: 'bg-ds-info/10 text-ds-info border-ds-info/30', icon: 'info' },
  success: { cls: 'bg-ds-success/10 text-ds-success border-ds-success/30', icon: 'check_circle' },
  warning: { cls: 'bg-ds-warning/10 text-ds-warning border-ds-warning/30', icon: 'warning' },
  danger: { cls: 'bg-ds-danger/10 text-ds-danger border-ds-danger/30', icon: 'error' },
  accent: { cls: 'bg-ds-accent-soft text-ds-accent border-ds-accent/30', icon: 'info' },
};

/** Small status label. Always text + optional icon: never colour alone. */
export function Badge({ tone = 'neutral', icon, children, className }) {
  const t = TONES[tone] || TONES.neutral;
  return (
    <span className={cx('inline-flex items-center gap-1 h-6 px-2 rounded-full border text-xs font-semibold whitespace-nowrap', t.cls, className)}>
      {icon && <Icon name={icon} size={14} />}
      {children}
    </span>
  );
}

/**
 * Inline message. `live` makes it a polite live region so screen readers
 * announce it when it appears (form results, async outcomes).
 */
export function StatusMessage({ tone = 'info', title, children, live = false, action, className }) {
  const t = TONES[tone] || TONES.info;
  return (
    <div
      role={live ? (tone === 'danger' ? 'alert' : 'status') : undefined}
      className={cx('flex gap-3 rounded-ds-md border p-3 sm:p-4', t.cls, className)}
    >
      <Icon name={t.icon} size={20} className="mt-0.5" />
      <div className="min-w-0 flex-1 text-sm">
        {title && <p className="font-semibold text-ds-text">{title}</p>}
        {children && <div className={cx('text-ds-text-2', title && 'mt-0.5')}>{children}</div>}
        {action && <div className="mt-3">{action}</div>}
      </div>
    </div>
  );
}

function StateBlock({ icon, title, description, action, tone = 'neutral', className, headingLevel = 2 }) {
  const H = `h${headingLevel}`;
  return (
    <div className={cx('flex flex-col items-center text-center gap-3 py-12 px-6 rounded-ds-lg border border-dashed border-ds-border', className)}>
      <span className={cx('grid place-items-center w-12 h-12 rounded-full', tone === 'danger' ? 'bg-ds-danger/10 text-ds-danger' : 'bg-ds-surface-2 text-ds-text-2')}>
        <Icon name={icon} size={24} />
      </span>
      <H className="text-base font-semibold text-ds-text">{title}</H>
      {description && <p className="max-w-md text-sm text-ds-text-2">{description}</p>}
      {action}
    </div>
  );
}

export function EmptyState({ icon = 'search_off', ...props }) {
  return <StateBlock icon={icon} {...props} />;
}

/** Error with an optional retry. Never shows raw server messages. */
export function ErrorState({ icon = 'cloud_off', title, description, onRetry, retryLabel, ...props }) {
  return (
    <div role="alert">
      <StateBlock
        icon={icon}
        tone="danger"
        title={title}
        description={description}
        action={onRetry && <Button variant="secondary" size="sm" icon="refresh" onClick={onRetry}>{retryLabel}</Button>}
        {...props}
      />
    </div>
  );
}

export function Skeleton({ className }) {
  return <div aria-hidden="true" className={cx('ds-skeleton rounded-ds-sm', className)} />;
}
