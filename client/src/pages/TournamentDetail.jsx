import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import api from '../services/api';
import { useTranslation } from '../i18n';
import { useAuthStore } from '../store/authStore';
import { useToastStore } from '../store/toastStore';
import { formatMoney as formatMoneyObj, getActiveCurrency } from '../utils/money.js';
import { currencyFor } from '../utils/tournaments.js';
import { SCOPE_STYLE, elapsedPercent, tournamentTitle, formatScore, medal } from '../utils/tournaments.js';
import AnimatedMoney from '../components/tournaments/AnimatedMoney.jsx';
import Countdown from '../components/tournaments/Countdown.jsx';
import { ScopeBadge, PhaseBadge, DemoBadge } from '../components/tournaments/TournamentBadges.jsx';

const formatMoney = (amount, code) => formatMoneyObj(amount, currencyFor(code, getActiveCurrency()));

const ERROR_KEYS = {
  INSUFFICIENT_BALANCE: 'tournaments.error.insufficient',
  ALREADY_JOINED: 'tournaments.error.alreadyJoined',
  TOURNAMENT_FULL: 'tournaments.error.full',
  TOURNAMENT_CLOSED: 'tournaments.error.closed',
  RESPONSIBLE_GAMING_BLOCK: 'tournaments.error.responsibleGaming',
  CURRENCY_MISMATCH: 'tournaments.error.currency',
};

export default function TournamentDetail() {
  const { id } = useParams();
  const { t, locale } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const updateBalance = useAuthStore((s) => s.updateBalance);
  const addToast = useToastStore((s) => s.add);
  const [data, setData] = useState(null);
  const [mine, setMine] = useState(null);
  const [notFound, setNotFound] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [joining, setJoining] = useState(false);

  const load = useCallback(() => {
    api.get(`/tournaments/${id}`)
      .then((r) => setData(r.data))
      .catch((e) => { if (e.response?.status === 404) setNotFound(true); });
    if (user) api.get(`/tournaments/${id}/me`).then((r) => setMine(r.data.entry)).catch(() => {});
  }, [id, user]);

  useEffect(() => {
    load();
    const iv = setInterval(load, 15000);
    return () => clearInterval(iv);
  }, [load]);

  async function join() {
    setJoining(true);
    try {
      await api.post(`/tournaments/${id}/join`);
      addToast(t('tournaments.joined'), 'success');
      const tr = data?.tournament;
      if (tr?.chargesEntryFee && typeof user?.balance === 'number') updateBalance(Math.round((user.balance - tr.entryFee) * 100) / 100);
      setConfirming(false);
      load();
    } catch (e) {
      const code = e.response?.data?.error?.code;
      addToast(ERROR_KEYS[code] ? t(ERROR_KEYS[code]) : t('tournaments.error.generic'), 'error');
      if (code === 'ALREADY_JOINED') { setConfirming(false); load(); }
    } finally {
      setJoining(false);
    }
  }

  if (notFound) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 text-center text-text-3">
        <div className="text-4xl">🏆</div>
        <p className="mt-2">{t('tournaments.notFound')}</p>
        <Link to="/tournaments" className="mt-4 inline-block text-primary">{t('tournaments.backToList')}</Link>
      </div>
    );
  }
  if (!data) return <div className="mx-auto max-w-6xl px-4 py-6"><div className="h-72 animate-pulse rounded-2xl bg-bg-card" /></div>;

  const tr = data.tournament;
  const s = SCOPE_STYLE[tr.scope] || SCOPE_STYLE.all;
  const open = tr.phase === 'running' || tr.phase === 'upcoming';
  const live = tr.phase === 'running';
  const full = tr.maxParticipants > 0 && tr.participantCount >= tr.maxParticipants;

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <Link to="/tournaments" className="mb-3 inline-flex items-center gap-1 text-sm text-text-3 hover:text-text-1">
        <span className="material-symbols-outlined !text-[16px]" aria-hidden="true">arrow_back</span>{t('tournaments.backToList')}
      </Link>

      <section className="relative overflow-hidden rounded-2xl p-5 sm:p-7" style={{ background: `linear-gradient(135deg, ${s.from}, ${s.to})` }}>
        <span className="material-symbols-outlined pointer-events-none absolute -right-6 -top-6 !text-[180px] text-white/10" aria-hidden="true">emoji_events</span>
        <div className="relative flex flex-wrap items-center gap-1.5">
          <PhaseBadge phase={tr.phase} />
          <ScopeBadge scope={tr.scope} />
          {tr.isDemo && <DemoBadge />}
        </div>
        <div className="relative mt-3 grid gap-6 md:grid-cols-[1fr_auto] md:items-end">
          <div>
            <h1 className="text-2xl font-black text-white sm:text-3xl">{tournamentTitle(tr, t)}</h1>
            {tr.description && <p className="mt-2 max-w-2xl text-sm text-white/85">{tr.description}</p>}
            <div className="mt-4 text-white"><Countdown item={tr} className="text-base" /></div>
            {live && (
              <div className="mt-2 h-2 max-w-md overflow-hidden rounded-full bg-black/25">
                <div className="h-full rounded-full bg-white/90" style={{ width: `${elapsedPercent(tr)}%` }} />
              </div>
            )}
          </div>
          <div className="rounded-2xl bg-black/25 p-4 text-white backdrop-blur md:min-w-[260px]">
            <div className="text-[11px] font-bold uppercase tracking-wide text-white/75">{t('tournaments.prizePool')}</div>
            <AnimatedMoney value={tr.prizePool} currency={tr.currency} className="text-4xl font-black" />
            {tr.perEntry > 0 && open && (
              <div className="mt-1 text-xs font-semibold text-white/85">▲ {t('tournaments.perEntryGrowth', { amount: formatMoney(tr.perEntry, tr.currency) })}</div>
            )}
            {tr.guaranteedPool > 0 && (
              <div className="mt-1 text-xs text-white/70">{t('tournaments.guaranteed', { amount: formatMoney(tr.guaranteedPool, tr.currency) })}</div>
            )}
          </div>
        </div>
      </section>

      <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_340px]">
        <div className="space-y-5">
          <section className="rounded-2xl border border-white/10 bg-bg-card">
            <div className="flex items-center justify-between px-4 pt-4">
              <h2 className="font-extrabold text-text-1">{t('tournaments.leaderboard')}</h2>
              <span className="text-xs text-text-3">{t('tournaments.participantsCount', { count: tr.participantCount })}</span>
            </div>
            {data.leaderboard.length ? (
              <div className="overflow-x-auto p-2">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-text-3">
                      <th className="px-3 py-2 w-14">{t('tournaments.rank')}</th>
                      <th className="px-3 py-2">{t('tournaments.player')}</th>
                      <th className="px-3 py-2 text-right">{t(`tournaments.scoreLabel.${tr.scoring}`)}</th>
                      <th className="px-3 py-2 text-right">{tr.phase === 'settled' || tr.phase === 'finished' ? t('tournaments.prize') : t('tournaments.prizeIfEnded')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.leaderboard.map((r) => {
                      const me = mine && mine.rank === r.rank && mine.score === r.score;
                      return (
                        <tr key={`${r.rank}-${r.name}`} className={`border-t border-white/5 ${me ? 'bg-primary/10' : ''}`}>
                          <td className="px-3 py-2 font-bold text-text-2">{medal(r.rank) || r.rank}</td>
                          <td className="px-3 py-2 text-text-1">{me ? `${mine.name} (${t('tournaments.you')})` : r.name}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-text-1">{formatScore(r.score, locale)}</td>
                          <td className="px-3 py-2 text-right tabular-nums font-semibold text-success">{r.prize > 0 ? formatMoney(r.prize, tr.currency) : '–'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="px-4 py-10 text-center text-sm text-text-3">{t(tr.phase === 'upcoming' ? 'tournaments.leaderboardNotStarted' : 'tournaments.leaderboardEmpty')}</div>
            )}
          </section>

          <section className="rounded-2xl border border-white/10 bg-bg-card p-4">
            <h2 className="mb-3 font-extrabold text-text-1">{t('tournaments.rules')}</h2>
            <ul className="space-y-2 text-sm text-text-2">
              <Rule icon="leaderboard">{t(`tournaments.scoring.${tr.scoring}`)}</Rule>
              <Rule icon="category">{t(`tournaments.scopeRule.${tr.scope}`)}</Rule>
              {tr.minBet > 0 && <Rule icon="payments">{t('tournaments.minBetRule', { amount: formatMoney(tr.minBet, tr.currency) })}</Rule>}
              {tr.scope !== 'casino' && tr.minOdds > 1 && <Rule icon="trending_up">{t('tournaments.minOddsRule', { odds: tr.minOdds })}</Rule>}
              <Rule icon="schedule">{t('tournaments.windowRule', { start: new Date(tr.startsAt).toLocaleString(locale), end: new Date(tr.endsAt).toLocaleString(locale) })}</Rule>
              <Rule icon="savings">{t('tournaments.poolRule')}</Rule>
              <Rule icon="balance">{t('tournaments.tieRule')}</Rule>
              {tr.isDemo && <Rule icon="info">{t('tournaments.demoHint')}</Rule>}
            </ul>
          </section>
        </div>

        <aside className="space-y-5">
          <section className="rounded-2xl border border-white/10 bg-bg-card p-4">
            {mine ? (
              <div>
                <div className="text-xs font-bold uppercase text-text-3">{t('tournaments.yourPosition')}</div>
                <div className="mt-1 flex items-end justify-between">
                  <div className="text-3xl font-black text-text-1">{mine.rank ? `#${mine.rank}` : '–'}</div>
                  <div className="text-right">
                    <div className="text-xs text-text-3">{t(`tournaments.scoreLabel.${tr.scoring}`)}</div>
                    <div className="font-bold tabular-nums text-text-1">{formatScore(mine.score, locale)}</div>
                  </div>
                </div>
                {mine.prize > 0 && (
                  <div className="mt-3 rounded-lg bg-success/10 px-3 py-2 text-sm text-success">
                    {mine.prizeStatus === 'paid' ? t('tournaments.prizePaid', { amount: formatMoney(mine.prize, tr.currency) })
                      : mine.prizeStatus === 'demo' ? t('tournaments.prizeDemo', { amount: formatMoney(mine.prize, tr.currency) })
                        : mine.prizeStatus === 'pending' ? t('tournaments.prizePending', { amount: formatMoney(mine.prize, tr.currency) })
                          : t('tournaments.prizeProjected', { amount: formatMoney(mine.prize, tr.currency) })}
                  </div>
                )}
                {!mine.rank && live && <p className="mt-2 text-xs text-text-3">{t('tournaments.playToScore')}</p>}
              </div>
            ) : open ? (
              <div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-text-3">{t('tournaments.entry')}</span>
                  <span className="font-bold text-text-1">{tr.chargesEntryFee ? formatMoney(tr.entryFee, tr.currency) : t('tournaments.free')}</span>
                </div>
                {user ? (
                  <button onClick={() => setConfirming(true)} disabled={full}
                    className="mt-3 w-full rounded-lg bg-gradient-to-r from-primary to-accent px-4 py-3 text-sm font-black text-bg-deep transition hover:opacity-90 disabled:opacity-40">
                    {full ? t('tournaments.error.full') : t('tournaments.join')}
                  </button>
                ) : (
                  <Link to={`/login?redirect=/tournaments/${id}`} className="mt-3 block w-full rounded-lg bg-gradient-to-r from-primary to-accent px-4 py-3 text-center text-sm font-black text-bg-deep">
                    {t('tournaments.loginToJoin')}
                  </Link>
                )}
                <p className="mt-2 text-xs text-text-3">{t('tournaments.joinHint')}</p>
              </div>
            ) : (
              <div className="text-sm text-text-3">{t('tournaments.closedForEntries')}</div>
            )}
          </section>

          <section className="rounded-2xl border border-white/10 bg-bg-card p-4">
            <h2 className="mb-1 font-extrabold text-text-1">{t('tournaments.prizeTable')}</h2>
            <p className="mb-3 text-xs text-text-3">{t('tournaments.prizeTableHint')}</p>
            <ol className="space-y-1">
              {data.prizes.map((p) => (
                <li key={p.rank} className="flex items-center justify-between rounded-lg bg-white/[0.03] px-3 py-1.5 text-sm">
                  <span className="text-text-2">{medal(p.rank) || `#${p.rank}`}</span>
                  <span className="text-xs text-text-3">%{p.percent}</span>
                  <span className="font-semibold tabular-nums text-text-1">{formatMoney(p.prize, tr.currency)}</span>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => !joining && setConfirming(false)}>
          <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-bg-card p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-black text-text-1">{tournamentTitle(tr, t)}</h3>
            <p className="mt-2 text-sm text-text-2">
              {tr.chargesEntryFee
                ? t('tournaments.confirmPaid', { amount: formatMoney(tr.entryFee, tr.currency) })
                : tr.isDemo ? t('tournaments.confirmDemo') : t('tournaments.confirmFree')}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setConfirming(false)} disabled={joining} className="rounded-lg border border-white/10 px-4 py-2 text-sm text-text-2">{t('common.cancel')}</button>
              <button onClick={join} disabled={joining} className="rounded-lg bg-gradient-to-r from-primary to-accent px-4 py-2 text-sm font-bold text-bg-deep disabled:opacity-50">
                {joining ? t('tournaments.joining') : t('tournaments.join')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Rule({ icon, children }) {
  return (
    <li className="flex gap-2">
      <span className="material-symbols-outlined mt-0.5 !text-[18px] text-primary" aria-hidden="true">{icon}</span>
      <span>{children}</span>
    </li>
  );
}
