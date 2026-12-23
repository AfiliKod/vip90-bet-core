import { useCallback, useEffect, useState } from 'react';
import api from '../../services/api';
import { useTranslation } from '../../i18n';
import { formatMoney as formatMoneyObj, getActiveCurrency } from '../../utils/money.js';
import { currencyFor } from '../../utils/tournaments.js';
import { tournamentTitle, formatScore } from '../../utils/tournaments.js';
import AdminPageHeader, { ADMIN_BTN, ADMIN_BTN_PRIMARY } from '../../components/admin/AdminPageHeader.jsx';
import { AdminTable, AdminTableRow, AdminTableCell, AdminKpiCard, AdminTableActionsCell, ActiveSwitch } from '../../components/admin/AdminTable.jsx';
import RowActions from '../../components/admin/RowActions.jsx';
import DetailDrawer from '../../components/admin/DetailDrawer.jsx';
import RewardRestrictionsNotice from '../../components/admin/RewardRestrictionsNotice.jsx';
import { showsEntryFeeFields } from '../../utils/ncRewardOptions.js';

const formatMoney = (amount, code) => formatMoneyObj(amount, currencyFor(code, getActiveCurrency()));

const toLocalInput = (d) => {
  const x = new Date(d);
  const off = x.getTimezoneOffset() * 60000;
  return new Date(x.getTime() - off).toISOString().slice(0, 16);
};

function emptyForm(defaults) {
  const start = new Date(Date.now() + 3600e3);
  start.setMinutes(0, 0, 0);
  return {
    title: '', description: '', scope: 'casino', scoring: 'wager',
    startsAt: toLocalInput(start), endsAt: toLocalInput(start.getTime() + 24 * 3600e3),
    entryFee: 0, poolContributionPct: 80, poolPerEntry: 0, guaranteedPool: 1000, maxPool: 0,
    maxParticipants: 0, minBet: 0, minOdds: 1, prizePercents: (defaults?.prizePercents || []).join(', '), isDemo: false,
  };
}

const STATUS_TONE = {
  draft: 'bg-white/10 text-text-2',
  upcoming: 'bg-info/15 text-info',
  running: 'bg-success/15 text-success',
  finished: 'bg-warning/15 text-warning',
  settled: 'bg-primary/15 text-primary',
  cancelled: 'bg-danger/15 text-danger',
};

/**
 * Admin — tournaments (spec: docs/superpowers/specs/2026-12-05-tournaments-design.md).
 * Money moves only through "Pay prizes" and "Cancel and refund"; both are audited.
 */
export default function AdminTournaments() {
  const { t, locale } = useTranslation();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState(null);
  const [confirm, setConfirm] = useState(null); // { title, body, run }
  const [demoCount, setDemoCount] = useState(10);

  const errMsg = (e) => {
    const code = e.response?.data?.error?.code;
    const key = code ? `admin.tournaments.err.${code}` : null;
    const tr = key ? t(key) : null;
    return tr && tr !== key ? tr : (e.response?.data?.error?.message || t('admin.tournaments.err.generic'));
  };

  const load = useCallback(() => {
    api.get('/admin/tournaments').then((r) => { setData(r.data); setError(''); }).catch((e) => setError(errMsg(e)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openDetail = useCallback((id) => {
    api.get(`/admin/tournaments/${id}`).then((r) => setDetail(r.data)).catch((e) => setError(errMsg(e)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { load(); const iv = setInterval(load, 30000); return () => clearInterval(iv); }, [load]);

  async function act(fn, okKey, after) {
    setError(''); setNotice('');
    try {
      const r = await fn();
      if (okKey) setNotice(t(okKey, r?.data || {}));
      load();
      if (after) after(r);
    } catch (e) { setError(errMsg(e)); }
  }

  function openEdit(item) {
    setForm({
      id: item.id, status: item.status, locked: item.status !== 'draft' || item.participantCount > 0,
      title: item.title, description: item.description || '', scope: item.scope, scoring: item.scoring,
      startsAt: toLocalInput(item.startsAt), endsAt: toLocalInput(item.endsAt),
      entryFee: item.entryFee, initialEntryFee: item.entryFee, poolContributionPct: item.poolContributionPct, poolPerEntry: item.poolPerEntry,
      guaranteedPool: item.guaranteedPool, maxPool: item.maxPool, maxParticipants: item.maxParticipants,
      minBet: item.minBet, minOdds: item.minOdds, prizePercents: (item.prizePercents || []).join(', '), isDemo: item.isDemo,
    });
  }

  async function save() {
    setSaving(true); setError('');
    const percents = String(form.prizePercents).split(/[,\s]+/).filter(Boolean).map(Number);
    const body = form.locked
      ? { title: form.title, description: form.description, endsAt: new Date(form.endsAt).toISOString(), maxParticipants: Number(form.maxParticipants) }
      : {
        title: form.title, description: form.description, scope: form.scope, scoring: form.scoring,
        startsAt: new Date(form.startsAt).toISOString(), endsAt: new Date(form.endsAt).toISOString(),
        entryFee: Number(form.entryFee), poolContributionPct: Number(form.poolContributionPct), poolPerEntry: Number(form.poolPerEntry),
        guaranteedPool: Number(form.guaranteedPool), maxPool: Number(form.maxPool), maxParticipants: Number(form.maxParticipants),
        minBet: Number(form.minBet), minOdds: Number(form.minOdds),
        ...(percents.length ? { prizePercents: percents } : {}),
        ...(form.id ? {} : { isDemo: Boolean(form.isDemo) }),
      };
    try {
      if (form.id) await api.patch(`/admin/tournaments/${form.id}`, body);
      else await api.post('/admin/tournaments', body);
      setForm(null);
      load();
    } catch (e) { setError(errMsg(e)); } finally { setSaving(false); }
  }

  const ask = (title, body, run) => setConfirm({ title, body, run });

  function actionsFor(item) {
    const id = item.id;
    const open = item.status === 'published';
    const list = [
      { key: 'view', label: t('admin.tournaments.actions.view'), icon: 'visibility', onClick: () => openDetail(id) },
    ];
    if (['draft', 'published'].includes(item.status)) list.push({ key: 'edit', label: t('admin.tournaments.actions.edit'), icon: 'edit', onClick: () => openEdit(item) });
    if (item.status === 'draft') list.push({ key: 'publish', label: t('admin.tournaments.actions.publish'), icon: 'rocket_launch', onClick: () => act(() => api.post(`/admin/tournaments/${id}/publish`), 'admin.tournaments.ok.published') });
    if (open && item.isDemo && data?.demo?.modeOn) list.push({ key: 'demo', label: t('admin.tournaments.actions.addDemo'), icon: 'group_add', onClick: () => openDetail(id) });
    if (open) list.push({ key: 'end', label: t('admin.tournaments.actions.endNow'), icon: 'stop_circle', onClick: () => ask(t('admin.tournaments.actions.endNow'), t('admin.tournaments.confirm.endNow'), () => act(() => api.post(`/admin/tournaments/${id}/end`), 'admin.tournaments.ok.ended')) });
    if (item.status === 'finished') list.push({ key: 'settle', label: item.isDemo ? t('admin.tournaments.actions.settleDemo') : t('admin.tournaments.actions.settle'), icon: 'payments', onClick: () => ask(t('admin.tournaments.actions.settle'), item.isDemo ? t('admin.tournaments.confirm.settleDemo') : t('admin.tournaments.confirm.settle', { amount: formatMoney(item.prizePool, item.currency) }), () => act(() => api.post(`/admin/tournaments/${id}/settle`), 'admin.tournaments.ok.settled')) });
    if (['draft', 'published', 'finished'].includes(item.status)) list.push({ key: 'cancel', label: t('admin.tournaments.actions.cancel'), icon: 'cancel', tone: 'danger', onClick: () => ask(t('admin.tournaments.actions.cancel'), t('admin.tournaments.confirm.cancel'), () => act(() => api.post(`/admin/tournaments/${id}/cancel`), 'admin.tournaments.ok.cancelled')) });
    if (item.status === 'draft' && item.participantCount === 0) list.push({ key: 'delete', label: t('admin.tournaments.actions.delete'), icon: 'delete', tone: 'danger', onClick: () => act(() => api.delete(`/admin/tournaments/${id}`), 'admin.tournaments.ok.deleted') });
    return list;
  }

  const items = data?.items || [];
  const phaseOf = (i) => (i.status === 'published' ? i.phase : i.status);
  const openPool = items.filter((i) => i.status === 'published').reduce((s, i) => s + (i.prizePool || 0), 0);

  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 py-5 sm:px-6">
      <AdminPageHeader
        crumbs={[{ label: t('admin.nav.groupEngagement') }, { label: t('admin.tournaments.title') }]}
        title={t('admin.tournaments.title')}
        sub={t('admin.tournaments.subtitle')}
        actions={<button onClick={() => setForm(emptyForm(data?.defaults))} className={ADMIN_BTN_PRIMARY}>{t('admin.tournaments.new')}</button>}
      />

      {error && <div className="mb-4 rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">{error}</div>}
      {notice && <div className="mb-4 rounded-lg border border-success/30 bg-success/10 p-3 text-sm text-success">{notice}</div>}

      <RewardRestrictionsNotice
        rewards={data?.rewards}
        explanationKey="admin.rewardRestrictions.tournamentsExplanation"
        warningKey="admin.rewardRestrictions.tournamentsWarning"
      />

      {data && (
        <section className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
          <AdminKpiCard label={t('admin.tournaments.kpi.running')} value={items.filter((i) => i.status === 'published' && i.phase === 'running').length.toLocaleString(locale)} />
          <AdminKpiCard label={t('admin.tournaments.kpi.upcoming')} value={items.filter((i) => i.status === 'published' && i.phase === 'upcoming').length.toLocaleString(locale)} />
          <AdminKpiCard label={t('admin.tournaments.kpi.openPool')} value={formatMoney(openPool, data.defaults?.currency)} />
          <AdminKpiCard label={t('admin.tournaments.kpi.awaitingPayout')} value={items.filter((i) => i.status === 'finished').length.toLocaleString(locale)} tone="text-warning" />
        </section>
      )}

      {data?.demo?.modeOn && (
        <div className="mb-4 flex flex-wrap items-center gap-4 rounded-xl border border-warning/30 bg-warning/5 p-4">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[9px] bg-warning/15 text-warning">
            <span className="material-symbols-outlined !text-[18px]" aria-hidden="true">smart_toy</span>
          </span>
          <div className="min-w-[240px] flex-1">
            <div className="text-sm font-extrabold text-text-1">{t('admin.tournaments.demo.title')}</div>
            <div className="text-xs text-text-3">{t('admin.tournaments.demo.hint')}</div>
          </div>
          <ActiveSwitch
            checked={Boolean(data.demo.autopilot)}
            label={t('admin.tournaments.demo.autopilot')}
            onChange={() => { const v = !data.demo.autopilot; act(() => api.post('/admin/tournaments/demo/autopilot', { enabled: v }), v ? 'admin.tournaments.ok.autopilotOn' : 'admin.tournaments.ok.autopilotOff'); }}
          />
        </div>
      )}

      {!data ? (
        <div className="rounded-xl border border-white/10 bg-bg-card p-4 text-sm text-text-3">{t('common.loading')}</div>
      ) : (
        <AdminTable
          empty={!items.length}
          emptyLabel={t('admin.tournaments.empty')}
          columns={[
            { key: 'title', label: t('admin.tournaments.col.title') },
            { key: 'status', label: t('admin.tournaments.col.status') },
            { key: 'format', label: t('admin.tournaments.col.format') },
            { key: 'window', label: t('admin.tournaments.col.window') },
            { key: 'pool', label: t('admin.tournaments.col.pool'), align: 'right' },
            { key: 'entries', label: t('admin.tournaments.col.entries'), align: 'right' },
            { key: 'actions', label: '', align: 'right' },
          ]}
        >
          {items.map((i) => (
            <AdminTableRow key={i.id} dimmed={i.status === 'cancelled'}>
              <AdminTableCell>
                <button onClick={() => openDetail(i.id)} className="text-left font-medium text-text-1 hover:text-primary">{tournamentTitle(i, t)}</button>
                {i.isDemo && <span className="ml-2 rounded-full bg-warning/20 px-1.5 py-0.5 text-[10px] font-extrabold uppercase text-warning">{t('tournaments.demo')}</span>}
              </AdminTableCell>
              <AdminTableCell>
                <span className={`rounded-full px-2 py-[3px] text-[10.5px] font-extrabold uppercase ${STATUS_TONE[phaseOf(i)] || ''}`}>{t(`tournaments.phase.${phaseOf(i)}`)}</span>
              </AdminTableCell>
              <AdminTableCell><span className="text-xs text-text-2">{t(`tournaments.scope.${i.scope}`)} · {t(`admin.tournaments.scoring.${i.scoring}`)}</span></AdminTableCell>
              <AdminTableCell><span className="text-xs text-text-3">{new Date(i.startsAt).toLocaleString(locale)} → {new Date(i.endsAt).toLocaleString(locale)}</span></AdminTableCell>
              <AdminTableCell align="right"><span className="font-semibold tabular-nums">{formatMoney(i.prizePool, i.currency)}</span></AdminTableCell>
              <AdminTableCell align="right"><span className="tabular-nums">{i.participantCount}{i.maxParticipants ? ` / ${i.maxParticipants}` : ''}</span></AdminTableCell>
              <AdminTableActionsCell><RowActions label={t('admin.tournaments.col.actions')} items={actionsFor(i)} /></AdminTableActionsCell>
            </AdminTableRow>
          ))}
        </AdminTable>
      )}

      <DetailDrawer
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title={detail ? tournamentTitle(detail.tournament, t) : ''}
        subtitle={detail ? `${t(`tournaments.phase.${phaseOf(detail.tournament)}`)} · ${formatMoney(detail.tournament.prizePool, detail.tournament.currency)}` : ''}
      >
        {detail && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-2 text-xs">
              <Info label={t('admin.tournaments.f.scope')} value={t(`tournaments.scope.${detail.tournament.scope}`)} />
              <Info label={t('admin.tournaments.f.scoring')} value={t(`admin.tournaments.scoring.${detail.tournament.scoring}`)} />
              <Info label={t('admin.tournaments.f.entryFee')} value={detail.tournament.isDemo ? t('admin.tournaments.demoEntry', { amount: formatMoney(detail.tournament.entryFee, detail.tournament.currency) }) : formatMoney(detail.tournament.entryFee, detail.tournament.currency)} />
              <Info label={t('admin.tournaments.f.perEntry')} value={formatMoney(detail.tournament.perEntry, detail.tournament.currency)} />
              <Info label={t('admin.tournaments.f.guaranteedPool')} value={formatMoney(detail.tournament.guaranteedPool, detail.tournament.currency)} />
              <Info label={t('admin.tournaments.col.entries')} value={String(detail.tournament.participantCount)} />
            </div>

            {detail.tournament.isDemo && detail.tournament.status === 'published' && data?.demo?.modeOn && (
              <div className="flex flex-wrap items-end gap-2 rounded-lg border border-warning/30 bg-warning/5 p-3">
                <label className="text-xs text-text-3">
                  {t('admin.tournaments.demo.count')}
                  <input type="number" min="1" max="200" value={demoCount} onChange={(e) => setDemoCount(e.target.value)}
                    className="mt-1 h-9 w-24 rounded-lg border border-white/10 bg-bg-base px-3 text-sm text-text-1" />
                </label>
                <button className={ADMIN_BTN_PRIMARY}
                  onClick={() => act(() => api.post(`/admin/tournaments/${detail.tournament.id}/demo-players`, { count: Number(demoCount) }), 'admin.tournaments.ok.demoAdded', () => openDetail(detail.tournament.id))}>
                  {t('admin.tournaments.actions.addDemo')}
                </button>
              </div>
            )}

            <div>
              <h4 className="mb-2 text-sm font-extrabold text-text-1">{t('tournaments.prizeTable')}</h4>
              <div className="flex flex-wrap gap-1.5">
                {detail.prizes.map((p) => (
                  <span key={p.rank} className="rounded-md bg-white/5 px-2 py-1 text-xs text-text-2">#{p.rank} · %{p.percent} · {formatMoney(p.prize, detail.tournament.currency)}</span>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <h4 className="text-sm font-extrabold text-text-1">{t('tournaments.leaderboard')}</h4>
                {detail.tournament.status === 'published' && (
                  <button className={ADMIN_BTN} onClick={() => act(() => api.post(`/admin/tournaments/${detail.tournament.id}/refresh`), null, () => openDetail(detail.tournament.id))}>
                    {t('admin.tournaments.actions.refresh')}
                  </button>
                )}
              </div>
              <div className="max-h-[50vh] overflow-y-auto rounded-lg border border-white/10">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-bg-card text-left text-text-3">
                    <tr>
                      <th className="px-2 py-1.5">#</th>
                      <th className="px-2 py-1.5">{t('tournaments.player')}</th>
                      <th className="px-2 py-1.5 text-right">{t('admin.tournaments.score')}</th>
                      <th className="px-2 py-1.5 text-right">{t('tournaments.prize')}</th>
                      <th className="px-2 py-1.5">{t('admin.tournaments.col.status')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.entries.map((e) => (
                      <tr key={e.userId} className="border-t border-white/5">
                        <td className="px-2 py-1.5 text-text-2">{e.rank ?? '–'}</td>
                        <td className="px-2 py-1.5 text-text-1">
                          {e.username}
                          {e.isDemo && <span className="ml-1 text-[10px] font-bold uppercase text-warning">{t('tournaments.demo')}</span>}
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{formatScore(e.score, locale)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{e.prize > 0 ? formatMoney(e.prize, detail.tournament.currency) : '–'}</td>
                        <td className="px-2 py-1.5 text-text-3">
                          {e.refundedAt ? t('admin.tournaments.entry.refunded') : t(`admin.tournaments.prizeStatus.${e.prizeStatus}`)}
                        </td>
                      </tr>
                    ))}
                    {!detail.entries.length && <tr><td colSpan={5} className="px-2 py-6 text-center text-text-3">{t('tournaments.leaderboardEmpty')}</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </DetailDrawer>

      {form && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setForm(null)}>
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-white/10 bg-bg-card p-5" onClick={(e) => e.stopPropagation()}>
            <h2 className="mb-1 font-semibold text-text-1">{form.id ? t('admin.tournaments.editTitle') : t('admin.tournaments.newTitle')}</h2>
            {form.locked && <p className="mb-3 text-xs text-warning">{t('admin.tournaments.lockedHint')}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('admin.tournaments.f.title')} full>
                <input value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} className={INPUT} />
              </Field>
              <Field label={t('admin.tournaments.f.description')} full>
                <textarea rows={2} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} className={`${INPUT} h-auto py-2`} />
              </Field>
              <Field label={t('admin.tournaments.f.scope')}>
                <select disabled={form.locked} value={form.scope} onChange={(e) => setForm((f) => ({ ...f, scope: e.target.value, scoring: e.target.value !== 'sports' && f.scoring === 'odds' ? 'wager' : f.scoring }))} className={INPUT}>
                  {['casino', 'sports', 'all'].map((s) => <option key={s} value={s}>{t(`tournaments.scope.${s}`)}</option>)}
                </select>
              </Field>
              <Field label={t('admin.tournaments.f.scoring')} hint={t(`tournaments.scoring.${form.scoring}`)}>
                <select disabled={form.locked} value={form.scoring} onChange={(e) => setForm((f) => ({ ...f, scoring: e.target.value }))} className={INPUT}>
                  {['wager', 'wins', ...(form.scope === 'sports' ? ['odds'] : [])].map((s) => <option key={s} value={s}>{t(`admin.tournaments.scoring.${s}`)}</option>)}
                </select>
              </Field>
              <Field label={t('admin.tournaments.f.startsAt')}>
                <input type="datetime-local" disabled={form.locked} value={form.startsAt} onChange={(e) => setForm((f) => ({ ...f, startsAt: e.target.value }))} className={INPUT} />
              </Field>
              <Field label={t('admin.tournaments.f.endsAt')}>
                <input type="datetime-local" value={form.endsAt} onChange={(e) => setForm((f) => ({ ...f, endsAt: e.target.value }))} className={INPUT} />
              </Field>
              {showsEntryFeeFields({ noncustodial: Boolean(data?.rewards?.noncustodial), entryFee: form.initialEntryFee ?? 0 }) ? (
                <>
                  <Num form={form} setForm={setForm} k="entryFee" label={t('admin.tournaments.f.entryFee')} />
                  <Num form={form} setForm={setForm} k="poolContributionPct" label={t('admin.tournaments.f.contribution')} max={100} />
                </>
              ) : (
                <p className="text-[11px] text-text-3 sm:col-span-2">{t('admin.rewardRestrictions.freeRollHint')}</p>
              )}
              <Num form={form} setForm={setForm} k="poolPerEntry" label={t('admin.tournaments.f.boost')} hint={t('admin.tournaments.f.boostHint')} />
              <Num form={form} setForm={setForm} k="guaranteedPool" label={t('admin.tournaments.f.guaranteedPool')} />
              <Num form={form} setForm={setForm} k="maxPool" label={t('admin.tournaments.f.maxPool')} hint={t('admin.tournaments.f.zeroNoLimit')} />
              <Num form={form} setForm={setForm} k="maxParticipants" label={t('admin.tournaments.f.maxParticipants')} hint={t('admin.tournaments.f.zeroNoLimit')} editableWhenLocked />
              <Num form={form} setForm={setForm} k="minBet" label={t('admin.tournaments.f.minBet')} />
              {form.scope !== 'casino' && <Num form={form} setForm={setForm} k="minOdds" label={t('admin.tournaments.f.minOdds')} step="0.05" />}
              <Field label={t('admin.tournaments.f.prizePercents')} hint={t('admin.tournaments.f.prizePercentsHint')} full>
                <input disabled={form.locked} value={form.prizePercents} onChange={(e) => setForm((f) => ({ ...f, prizePercents: e.target.value }))} className={INPUT} />
              </Field>
              {!form.id && data?.demo?.modeOn && (
                <label className="flex items-center gap-2 text-xs text-text-2 sm:col-span-2">
                  <input type="checkbox" checked={form.isDemo} onChange={(e) => setForm((f) => ({ ...f, isDemo: e.target.checked }))} className="accent-primary" />
                  {t('admin.tournaments.f.isDemo')}
                </label>
              )}
            </div>
            <PoolPreview form={form} currency={data?.defaults?.currency} t={t} />
            <div className="mt-5 flex justify-end gap-2 border-t border-white/10 pt-4">
              <button onClick={() => setForm(null)} className={ADMIN_BTN}>{t('common.cancel')}</button>
              <button onClick={save} disabled={saving || form.title.trim().length < 3} className={`${ADMIN_BTN_PRIMARY} disabled:opacity-40`}>
                {saving ? t('common.saving') : t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setConfirm(null)}>
          <div className="w-full max-w-sm rounded-xl border border-white/10 bg-bg-card p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-semibold text-text-1">{confirm.title}</h3>
            <p className="mt-2 text-sm text-text-2">{confirm.body}</p>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setConfirm(null)} className={ADMIN_BTN}>{t('common.cancel')}</button>
              <button onClick={() => { const run = confirm.run; setConfirm(null); run(); }} className={ADMIN_BTN_PRIMARY}>{t('admin.tournaments.confirm.yes')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const INPUT = 'mt-1 w-full h-9 rounded-lg bg-bg-base border border-white/10 px-3 text-sm text-text-1 disabled:opacity-50';

function Field({ label, hint, full, children }) {
  return (
    <label className={`block text-xs text-text-3 ${full ? 'sm:col-span-2' : ''}`}>
      {label}
      {children}
      {hint && <span className="mt-1 block text-[11px] text-text-3/80">{hint}</span>}
    </label>
  );
}

function Num({ form, setForm, k, label, hint, max, step = '1', editableWhenLocked = false }) {
  return (
    <Field label={label} hint={hint}>
      <input type="number" min="0" max={max} step={step} disabled={form.locked && !editableWhenLocked} value={form[k]}
        onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} className={INPUT} />
    </Field>
  );
}

function Info({ label, value }) {
  return (
    <div className="rounded-lg bg-white/[0.03] px-3 py-2">
      <div className="text-text-3">{label}</div>
      <div className="font-semibold text-text-1">{value}</div>
    </div>
  );
}

/** "With 10 / 50 / 100 players the pool is …" so the operator sees the growth before publishing. */
function PoolPreview({ form, currency, t }) {
  const per = Number(form.entryFee) * Number(form.poolContributionPct) / 100 + Number(form.poolPerEntry);
  const g = Number(form.guaranteedPool) || 0;
  const cap = Number(form.maxPool) || 0;
  const at = (n) => { const p = g + per * n; return cap > 0 ? Math.min(p, Math.max(cap, g)) : p; };
  return (
    <div className="mt-4 rounded-lg border border-white/10 bg-white/[0.02] p-3 text-xs text-text-2">
      <div className="mb-1 font-bold text-text-1">{t('admin.tournaments.preview.title')}</div>
      <div className="flex flex-wrap gap-3">
        {[10, 50, 100, 500].map((n) => (
          <span key={n}>{t('admin.tournaments.preview.at', { count: n })}: <b className="text-text-1">{formatMoney(Math.round(at(n) * 100) / 100, currency)}</b></span>
        ))}
      </div>
    </div>
  );
}
