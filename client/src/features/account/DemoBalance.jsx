import { useTranslation } from '../../i18n';
import { formatMoney } from '../../utils/money.js';
import { Icon, cx } from '../../ds';

/**
 * Read-only balance, exactly as the authorised API returned it
 * (GET /api/users/me → user.balance, updated by the server's
 * `balance:update` socket event). Formatted with Intl in the UI language and
 * the server's active currency. Always labelled as demo money; no control
 * here can change it.
 */
export default function DemoBalance({ user, compact = false, className }) {
  const { t } = useTranslation();
  const amount = typeof user?.balance === 'number' && Number.isFinite(user.balance) ? user.balance : null;
  const value = amount === null ? '—' : formatMoney(amount);
  if (compact) {
    return (
      <span className={cx('inline-flex flex-col items-end leading-tight', className)}>
        <span className="text-[11px] font-semibold text-ds-warning">{t('account.balance.demoShort')}</span>
        <span className="text-sm font-semibold text-ds-text tabular-nums" data-testid="header-balance">{value}</span>
      </span>
    );
  }
  return (
    <div className={cx('rounded-ds-lg border border-ds-border bg-ds-surface p-5', className)}>
      <div className="flex items-center gap-2 text-sm font-semibold text-ds-text-2">
        <Icon name="account_balance_wallet" size={20} />
        {t('account.balance.title')}
      </div>
      <p className="mt-3 text-3xl font-semibold tabular-nums text-ds-text" data-testid="demo-balance">{value}</p>
      <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-ds-warning">
        <Icon name="info" size={14} />
        {t('account.balance.demoNotice')}
      </p>
      {typeof user?.locked === 'number' && user.locked > 0 && (
        <p className="mt-1 text-xs text-ds-text-3">{t('account.balance.locked', { amount: formatMoney(user.locked) })}</p>
      )}
    </div>
  );
}
