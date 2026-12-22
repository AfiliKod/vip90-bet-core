import { useCallback, useEffect, useState } from 'react';
import api from '../../services/api';
import { useTranslation } from '../../i18n';
import { useFormatters } from '../../i18n/useFormatters.jsx';
import { formatMoney as formatMoneyObj, getActiveCurrency } from '../../utils/money.js';
import { currencyFor } from '../../utils/tournaments.js';
import AdminPageHeader, { AdminTabs } from '../../components/admin/AdminPageHeader.jsx';
import { AdminTable, AdminTableRow, AdminTableCell, AdminKpiCard, AdminTableActionsCell } from '../../components/admin/AdminTable.jsx';
import RowActions from '../../components/admin/RowActions.jsx';

const formatMoney = (amount, code) => formatMoneyObj(amount, currencyFor(code, getActiveCurrency()));

const REWARD_PAYOUT_FILTERS = ['all', 'failed', 'pending', 'delivering', 'paid'];

const STATUS_TONE = {
  pending: 'bg-warning/15 text-warning',
  delivering: 'bg-info/15 text-info',
  paid: 'bg-success/15 text-success',
  failed: 'bg-danger/15 text-danger',
};

/**
 * Admin — reward payouts (GET /api/admin/reward-payouts). A noncustodial tenant's rewards (tournament
 * prizes and refunds, promotion bonuses) are handed to its product module instead of the platform
 * balance; a failed hand-over is retried by a job, or here at once.
 */
export default function AdminRewardPayouts() {
  const { t, locale } = useTranslation();
  const fmt = useFormatters();
  const [status, setStatus] = useState('failed');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(null);

  const errMsg = useCallback((e) => {
    const code = e.response?.data?.error?.code;
    const key = code ? `admin.rewardPayouts.err.${code}` : null;
    const tr = key ? t(key) : null;
    return tr && tr !== key ? tr : (e.response?.data?.error?.message || t('admin.rewardPayouts.err.generic'));
  }, [t]);

  const load = useCallback(() => {
    const params = status === 'all' ? { limit: 200 } : { status, limit: 200 };
    api.get('/admin/reward-payouts', { params })
      .then((r) => { setData(r.data); setError(''); })
      .catch((e) => setError(errMsg(e)));
  }, [status, errMsg]);

  useEffect(() => { load(); const iv = setInterval(load, 30000); return () => clearInterval(iv); }, [load]);

  async function retry(id) {
    setBusy(id); setError(''); setNotice('');
    try {
      const r = await api.post(`/admin/reward-payouts/${id}/retry`);
      setNotice(r.data.result === 'paid' ? t('admin.rewardPayouts.ok.paid') : t('admin.rewardPayouts.ok.stillFailed'));
      load();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(null); }
  }

  const counts = data?.counts || {};
  const payouts = data?.payouts || [];

  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 py-5 sm:px-6">
      <AdminPageHeader
        crumbs={[{ label: t('admin.nav.groupEngagement') }, { label: t('admin.rewardPayouts.title') }]}
        title={t('admin.rewardPayouts.title')}
        sub={t('admin.rewardPayouts.subtitle')}
      >
        <AdminTabs
          items={REWARD_PAYOUT_FILTERS.map((key) => ({ key, label: t(`admin.rewardPayouts.filter.${key}`) }))}
          value={status}
          onChange={(key) => { setData(null); setStatus(key); }}
        />
      </AdminPageHeader>

      {error && <div className="mb-4 rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">{error}</div>}
      {notice && <div className="mb-4 rounded-lg border border-success/30 bg-success/10 p-3 text-sm text-success">{notice}</div>}

      <section className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <AdminKpiCard label={t('admin.rewardPayouts.filter.failed')} value={(counts.failed ?? 0).toLocaleString(locale)} tone={counts.failed ? 'text-danger' : 'text-text-1'} />
        <AdminKpiCard label={t('admin.rewardPayouts.filter.pending')} value={(counts.pending ?? 0).toLocaleString(locale)} />
        <AdminKpiCard label={t('admin.rewardPayouts.filter.delivering')} value={(counts.delivering ?? 0).toLocaleString(locale)} />
        <AdminKpiCard label={t('admin.rewardPayouts.filter.paid')} value={(counts.paid ?? 0).toLocaleString(locale)} tone="text-success" />
      </section>

      <AdminTable
        loading={!data && !error}
        empty={Boolean(data) && payouts.length === 0}
        emptyLabel={t('admin.rewardPayouts.empty')}
        columns={[
          { key: 'kind', label: t('admin.rewardPayouts.col.kind') },
          { key: 'player', label: t('admin.rewardPayouts.col.player') },
          { key: 'amount', label: t('admin.rewardPayouts.col.amount'), align: 'right' },
          { key: 'status', label: t('admin.rewardPayouts.col.status') },
          { key: 'attempts', label: t('admin.rewardPayouts.col.attempts'), align: 'right' },
          { key: 'created', label: t('admin.rewardPayouts.col.created') },
          { key: 'actions', label: '', align: 'right' },
        ]}
      >
        {payouts.map((p) => {
          const retryable = p.status === 'failed' || p.status === 'pending';
          return (
            <AdminTableRow key={p.id}>
              <AdminTableCell>
                <div className="font-medium text-text-1">{t(`admin.rewardPayouts.kind.${p.kind}`)}</div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-text-3" title={p.idempotencyKey}>{p.idempotencyKey}</div>
              </AdminTableCell>
              <AdminTableCell><span className="font-mono text-xs text-text-2">{p.userId}</span></AdminTableCell>
              <AdminTableCell align="right"><span className="font-mono font-semibold tabular-nums text-text-1">{formatMoney(p.amount, p.currency)}</span></AdminTableCell>
              <AdminTableCell>
                <span className={`rounded-full px-2 py-[3px] text-[10.5px] font-extrabold uppercase ${STATUS_TONE[p.status] || ''}`}>{t(`admin.rewardPayouts.filter.${p.status}`)}</span>
                {p.status === 'failed' && p.lastError && (
                  <div className="mt-1 max-w-[320px] truncate text-[11px] text-danger" title={p.lastError.message}>{p.lastError.code}: {p.lastError.message}</div>
                )}
                {p.status === 'failed' && p.nextAttemptAt && (
                  <div className="mt-0.5 text-[11px] text-text-3">{t('admin.rewardPayouts.nextAttempt', { at: fmt.formatDateTime(p.nextAttemptAt) })}</div>
                )}
              </AdminTableCell>
              <AdminTableCell align="right"><span className="font-mono text-xs tabular-nums text-text-2">{p.attempts}</span></AdminTableCell>
              <AdminTableCell><span className="whitespace-nowrap font-mono text-xs text-text-3">{fmt.formatDateTime(p.createdAt)}</span></AdminTableCell>
              <AdminTableActionsCell>
                <RowActions
                  label={t('admin.rewardPayouts.col.actions')}
                  items={retryable ? [
                    { key: 'retry', label: t('admin.rewardPayouts.retry'), icon: 'replay', disabled: busy === p.id, onClick: () => retry(p.id) },
                  ] : []}
                />
              </AdminTableActionsCell>
            </AdminTableRow>
          );
        })}
      </AdminTable>
    </div>
  );
}
