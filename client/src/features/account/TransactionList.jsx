import { useTranslation } from '../../i18n';
import { useFormatters } from '../../i18n/useFormatters.jsx';
import { formatMoney } from '../../utils/money.js';
import { Badge, Icon, Skeleton, cx } from '../../ds';
import { txDirection, txTypeKey, txStatusTone, txAbsAmount } from './txFormat.js';

export function TransactionListSkeleton({ rows = 5 }) {
  return (
    <ul aria-hidden="true" className="divide-y divide-ds-border">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex items-center gap-3 py-3"><Skeleton className="w-9 h-9 rounded-full" /><Skeleton className="h-4 flex-1" /><Skeleton className="h-4 w-20" /></li>
      ))}
    </ul>
  );
}

/** Read-only ledger list. Direction is shown by icon, sign and text — not colour alone. */
export default function TransactionList({ transactions }) {
  const { t } = useTranslation();
  const { formatDateTime } = useFormatters();
  return (
    <ul className="divide-y divide-ds-border" data-testid="transaction-list">
      {transactions.map(tx => {
        const dir = txDirection(tx);
        const sign = dir === 'credit' ? '+' : dir === 'debit' ? '−' : '';
        return (
          <li key={tx._id || tx.id} className="flex items-center gap-3 py-3">
            <span
              aria-hidden="true"
              className={cx('grid place-items-center w-9 h-9 rounded-full shrink-0', dir === 'credit' ? 'bg-ds-success/10 text-ds-success' : dir === 'debit' ? 'bg-ds-danger/10 text-ds-danger' : 'bg-ds-surface-2 text-ds-text-3')}
            >
              <Icon name={dir === 'credit' ? 'arrow_downward' : dir === 'debit' ? 'arrow_upward' : 'swap_horiz'} size={18} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ds-text truncate">{t(txTypeKey(tx.type))}</p>
              <p className="text-xs text-ds-text-3">
                <time dateTime={tx.createdAt}>{formatDateTime(tx.createdAt)}</time>
                {tx.status && tx.status !== 'completed' && <> · <Badge tone={txStatusTone(tx.status)} className="!h-5">{t(`account.tx.status.${tx.status}`)}</Badge></>}
              </p>
            </div>
            <p className="text-sm font-semibold tabular-nums text-ds-text whitespace-nowrap">
              <span className="ds-sr-only">{t(dir === 'credit' ? 'account.tx.credit' : dir === 'debit' ? 'account.tx.debit' : 'account.tx.neutral')} </span>
              <span aria-hidden="true">{sign}</span>{formatMoney(txAbsAmount(tx))}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
