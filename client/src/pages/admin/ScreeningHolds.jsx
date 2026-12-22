import { useCallback, useEffect, useState } from 'react';
import api from '../../services/api';
import { useTranslation } from '../../i18n';
import { useFormatters } from '../../i18n/useFormatters.jsx';
import { formatMoney as formatMoneyObj, getActiveCurrency } from '../../utils/money.js';
import { currencyFor } from '../../utils/tournaments.js';
import { AdminTable, AdminTableRow, AdminTableCell, AdminTableActionsCell, AdminPager } from '../../components/admin/AdminTable.jsx';
import RowActions from '../../components/admin/RowActions.jsx';

const formatMoney = (amount, code) => formatMoneyObj(amount, currencyFor(code, getActiveCurrency()));
const STATES = ['held', 'released', 'returned'];
const LIMIT = 30;
const STATE_TONE = {
  held: 'bg-warning/15 text-warning',
  released: 'bg-success/15 text-success',
  returned: 'bg-danger/15 text-danger',
};

/**
 * Wallet → Screening holds: crypto deposits whose source wallet was screened out
 * (GET /api/admin/crypto/screening-holds). Finance staff release a hold (credited as a
 * normal deposit) or return it with a reason (never credited; sending the USDT back is
 * the operator's own on-chain step).
 */
export default function AdminScreeningHolds() {
  const { t, locale } = useTranslation();
  const fmt = useFormatters();
  const [state, setState] = useState('held');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState(null); // { hold, action: 'release'|'return', text }

  const errMsg = useCallback((e) => {
    const code = e.response?.data?.error?.code;
    const key = code ? `admin.screeningHolds.err.${code}` : null;
    const tr = key ? t(key) : null;
    return tr && tr !== key ? tr : (e.response?.data?.error?.message || t('admin.screeningHolds.err.generic'));
  }, [t]);

  const load = useCallback(() => {
    api.get('/admin/crypto/screening-holds', { params: { state, page, limit: LIMIT } })
      .then((r) => { setData(r.data); setError(''); })
      .catch((e) => setError(errMsg(e)));
  }, [state, page, errMsg]);

  useEffect(() => { load(); }, [load]);

  async function submit() {
    if (!dialog) return;
    const { hold, action, text } = dialog;
    if (action === 'return' && !text.trim()) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const body = action === 'return' ? { reason: text.trim() } : (text.trim() ? { note: text.trim() } : {});
      await api.post(`/admin/crypto/screening-holds/${hold.id}/${action}`, body);
      setNotice(t(action === 'release' ? 'admin.screeningHolds.ok.released' : 'admin.screeningHolds.ok.returned'));
      setDialog(null);
      load();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }

  const holds = data?.holds || [];
  const counts = data?.counts || {};
  const pages = data ? Math.ceil(data.total / LIMIT) : 0;

  return (
    <>
      <p className="mb-3 text-xs text-text-3">{t('admin.screeningHolds.intro')}</p>

      <div className="mb-4 flex w-fit max-w-full gap-1 overflow-x-auto rounded-lg border border-white/10 bg-bg-card p-1">
        {STATES.map((key) => (
          <button key={key} type="button" onClick={() => { setState(key); setPage(1); }}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold transition ${state === key ? 'bg-white/10 text-text-1' : 'text-text-3 hover:text-text-1'}`}>
            {t(`admin.screeningHolds.state.${key}`)}
            {(counts[key] ?? 0) > 0 && (
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${key === 'held' ? 'bg-warning/15 text-warning' : 'bg-white/10 text-text-2'}`}>
                {counts[key].toLocaleString(locale)}
              </span>
            )}
          </button>
        ))}
      </div>

      {error && <div className="mb-4 rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">{error}</div>}
      {notice && <div className="mb-4 rounded-lg border border-success/30 bg-success/10 p-3 text-sm text-success">{notice}</div>}

      {dialog && (
        <div className="mb-4 rounded-xl border border-white/10 bg-bg-card p-4">
          <div className="text-sm font-extrabold text-text-1">
            {t(dialog.action === 'release' ? 'admin.screeningHolds.confirmRelease' : 'admin.screeningHolds.confirmReturn', {
              amount: formatMoney(dialog.hold.amount, dialog.hold.currency), user: dialog.hold.username || dialog.hold.userId,
            })}
          </div>
          <p className="mt-1 text-xs text-text-3">
            {t(dialog.action === 'release' ? 'admin.screeningHolds.releaseHint' : 'admin.screeningHolds.returnHint')}
          </p>
          <input
            value={dialog.text}
            maxLength={500}
            onChange={(e) => setDialog((d) => ({ ...d, text: e.target.value }))}
            placeholder={t(dialog.action === 'release' ? 'admin.screeningHolds.notePlaceholder' : 'admin.screeningHolds.reasonPlaceholder')}
            className="mt-3 w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-text-1 placeholder:text-text-3/50"
          />
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => setDialog(null)} disabled={busy}
              className="rounded-lg bg-white/5 px-3 py-1.5 text-xs font-medium text-text-2 transition hover:bg-white/10 disabled:opacity-50">
              {t('common.cancel')}
            </button>
            <button type="button" onClick={submit} disabled={busy || (dialog.action === 'return' && !dialog.text.trim())}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition disabled:opacity-50 ${dialog.action === 'release' ? 'bg-success hover:bg-success/90' : 'bg-danger hover:bg-danger/90'}`}>
              {t(dialog.action === 'release' ? 'admin.screeningHolds.release' : 'admin.screeningHolds.return')}
            </button>
          </div>
        </div>
      )}

      <AdminTable
        loading={!data && !error}
        empty={Boolean(data) && holds.length === 0}
        emptyLabel={t('admin.screeningHolds.empty')}
        columns={[
          { key: 'user', label: t('admin.screeningHolds.col.user') },
          { key: 'amount', label: t('admin.screeningHolds.col.amount'), align: 'right' },
          { key: 'source', label: t('admin.screeningHolds.col.source') },
          { key: 'state', label: t('admin.screeningHolds.col.state') },
          { key: 'date', label: t('admin.screeningHolds.col.date') },
          { key: 'actions', label: '', align: 'right' },
        ]}
      >
        {holds.map((h) => (
          <AdminTableRow key={h.id}>
            <AdminTableCell>
              <div className="truncate font-bold text-text-1">{h.username || '—'}</div>
              <div className="mt-0.5 truncate font-mono text-xs text-text-3">{h.email || h.userId}</div>
            </AdminTableCell>
            <AdminTableCell align="right">
              <span className="font-mono text-sm font-semibold tabular-nums text-text-1">{formatMoney(h.amount, h.currency)}</span>
              <div className="mt-0.5 font-mono text-xs text-text-3">{Number(h.usdtAmount).toFixed(2)} USDT</div>
            </AdminTableCell>
            <AdminTableCell>
              <div className="max-w-[260px] truncate font-mono text-xs text-text-2" title={h.fromAddress}>{h.fromAddress || t('admin.screeningHolds.noSource')}</div>
              <div className="mt-0.5 max-w-[260px] truncate font-mono text-[11px] text-text-3" title={h.txHash}>{h.txHash}</div>
            </AdminTableCell>
            <AdminTableCell>
              <span className={`rounded-full px-2 py-[3px] text-[10.5px] font-extrabold uppercase ${STATE_TONE[h.state] || ''}`}>{t(`admin.screeningHolds.state.${h.state}`)}</span>
              {h.review?.reason && <div className="mt-1 max-w-[260px] truncate text-[11px] text-text-3" title={h.review.reason}>{h.review.reason}</div>}
            </AdminTableCell>
            <AdminTableCell>
              <span className="whitespace-nowrap font-mono text-xs text-text-3">{fmt.formatDateTime(h.review?.at || h.createdAt)}</span>
            </AdminTableCell>
            <AdminTableActionsCell>
              <RowActions
                label={t('admin.screeningHolds.col.actions')}
                items={h.state === 'held' ? [
                  { key: 'release', label: t('admin.screeningHolds.release'), icon: 'check', tone: 'success', disabled: busy, onClick: () => setDialog({ hold: h, action: 'release', text: '' }) },
                  { key: 'return', label: t('admin.screeningHolds.return'), icon: 'undo', tone: 'danger', disabled: busy, onClick: () => setDialog({ hold: h, action: 'return', text: '' }) },
                ] : []}
              />
            </AdminTableActionsCell>
          </AdminTableRow>
        ))}
      </AdminTable>

      <AdminPager
        page={page}
        pages={pages}
        onPage={setPage}
        totalLabel={t('admin.screeningHolds.countLine', { count: (data?.total ?? 0).toLocaleString(locale), page, pages })}
      />
    </>
  );
}
