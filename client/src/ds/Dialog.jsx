import { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../i18n';
import { IconButton } from './Button.jsx';
import { useFocusTrap, useScrollLock } from './useFocusTrap.js';
import { cx } from './cx.js';

function Overlay({ onClose }) {
  return <div className="fixed inset-0 bg-black/60" aria-hidden="true" onClick={onClose} />;
}

/**
 * Modal dialog: focus trap, Escape closes, focus returns to the trigger,
 * background scroll is locked. `title` names the dialog (aria-labelledby).
 */
export function Dialog({ open, onClose, title, description, children, footer, size = 'md', initialFocusRef }) {
  const { t } = useTranslation();
  const ref = useRef(null);
  const titleId = `dlg${useId().replace(/:/g, '')}`;
  useFocusTrap(ref, open, { onEscape: onClose, initialFocusRef });
  useScrollLock(open);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-6">
      <Overlay onClose={onClose} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cx(
          'relative w-full bg-ds-surface border border-ds-border shadow-ds-2 rounded-t-ds-lg sm:rounded-ds-lg',
          'max-h-[90dvh] flex flex-col',
          size === 'sm' ? 'sm:max-w-sm' : size === 'lg' ? 'sm:max-w-2xl' : 'sm:max-w-lg',
        )}
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex items-start gap-3 p-5 pb-3">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-lg font-semibold text-ds-text">{title}</h2>
            {description && <p className="mt-1 text-sm text-ds-text-2">{description}</p>}
          </div>
          <IconButton icon="close" label={t('ds.dialog.close')} size="sm" onClick={onClose} />
        </div>
        <div className="px-5 pb-5 overflow-y-auto">{children}</div>
        {footer && <div className="px-5 py-4 border-t border-ds-border flex flex-wrap justify-end gap-2">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Side sheet with the same guarantees as Dialog. Used for the mobile menu. */
export function Drawer({ open, onClose, title, side = 'left', children, id }) {
  const { t } = useTranslation();
  const ref = useRef(null);
  const titleId = `drw${useId().replace(/:/g, '')}`;
  useFocusTrap(ref, open, { onEscape: onClose });
  useScrollLock(open);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[60]">
      <Overlay onClose={onClose} />
      <div
        ref={ref}
        id={id}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cx(
          'absolute top-0 bottom-0 w-[min(86vw,320px)] bg-ds-surface border-ds-border shadow-ds-2 flex flex-col',
          side === 'left' ? 'left-0 border-r' : 'right-0 border-l',
        )}
        style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex items-center justify-between gap-2 h-14 px-4 border-b border-ds-border">
          <h2 id={titleId} className="text-base font-semibold text-ds-text">{title}</h2>
          <IconButton icon="close" label={t('ds.dialog.close')} size="sm" onClick={onClose} />
        </div>
        <div className="flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
