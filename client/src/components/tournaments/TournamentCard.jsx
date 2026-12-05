import { Link } from 'react-router-dom';
import { useTranslation } from '../../i18n';
import { formatMoney as formatMoneyObj, getActiveCurrency } from '../../utils/money.js';
import { currencyFor } from '../../utils/tournaments.js';
import { SCOPE_STYLE, elapsedPercent, tournamentTitle, formatScore, medal } from '../../utils/tournaments.js';
import AnimatedMoney from './AnimatedMoney.jsx';
import Countdown from './Countdown.jsx';
import { ScopeBadge, PhaseBadge, DemoBadge } from './TournamentBadges.jsx';

const formatMoney = (amount, code) => formatMoneyObj(amount, currencyFor(code, getActiveCurrency()));

export default function TournamentCard({ item }) {
  const { t, locale } = useTranslation();
  const s = SCOPE_STYLE[item.scope] || SCOPE_STYLE.all;
  const free = !item.chargesEntryFee;
  return (
    <Link
      to={`/tournaments/${item.id}`}
      className="group flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-bg-card transition hover:-translate-y-0.5 hover:border-white/20 hover:shadow-lg"
    >
      <div className="relative p-4 pb-5" style={{ background: `linear-gradient(135deg, ${s.from}, ${s.to})` }}>
        <span className="material-symbols-outlined pointer-events-none absolute -right-3 -top-3 !text-[96px] text-white/10" aria-hidden="true">emoji_events</span>
        <div className="relative flex flex-wrap items-center gap-1.5">
          <PhaseBadge phase={item.phase} />
          <ScopeBadge scope={item.scope} />
          {item.isDemo && <DemoBadge />}
        </div>
        <h3 className="relative mt-3 line-clamp-2 text-lg font-black leading-tight text-white">{tournamentTitle(item, t)}</h3>
        <div className="relative mt-3">
          <div className="text-[11px] font-bold uppercase tracking-wide text-white/75">{t('tournaments.prizePool')}</div>
          <AnimatedMoney value={item.prizePool} currency={item.currency} className="text-3xl font-black text-white drop-shadow" />
          {item.perEntry > 0 && item.phase !== 'finished' && item.phase !== 'settled' && (
            <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[11px] font-bold text-white">
              <span className="material-symbols-outlined !text-[13px]" aria-hidden="true">trending_up</span>
              {t('tournaments.perEntryGrowth', { amount: formatMoney(item.perEntry, item.currency) })}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat label={t('tournaments.participants')} value={item.maxParticipants > 0 ? `${item.participantCount}/${item.maxParticipants}` : String(item.participantCount)} />
          <Stat label={t('tournaments.entry')} value={free ? t('tournaments.free') : formatMoney(item.entryFee, item.currency)} />
          <Stat label={t('tournaments.paidPlaces')} value={String(item.paidPlaces)} />
        </div>

        <div>
          <Countdown item={item} className="text-sm text-text-2" />
          {item.phase === 'running' && (
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
              <div className="h-full rounded-full" style={{ width: `${elapsedPercent(item)}%`, background: `linear-gradient(90deg, ${s.from}, ${s.to})` }} />
            </div>
          )}
        </div>

        {item.top?.length > 0 && (
          <ol className="space-y-1">
            {item.top.map((r) => (
              <li key={`${r.rank}-${r.name}`} className="flex items-center justify-between rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-xs">
                <span className="flex items-center gap-2 text-text-2">
                  <span className="w-5 text-center">{medal(r.rank) || r.rank}</span>
                  {r.name}
                </span>
                <span className="font-semibold tabular-nums text-text-1">{formatScore(r.score, locale)}</span>
              </li>
            ))}
          </ol>
        )}

        <span className="mt-auto inline-flex items-center justify-center gap-1 rounded-lg bg-gradient-to-r from-primary to-accent px-4 py-2 text-sm font-bold text-bg-deep transition group-hover:opacity-90">
          {item.phase === 'running' || item.phase === 'upcoming' ? t('tournaments.viewAndJoin') : t('tournaments.viewResults')}
          <span className="material-symbols-outlined !text-[16px]" aria-hidden="true">arrow_forward</span>
        </span>
      </div>
    </Link>
  );
}

function Stat({ label, value }) {
  return (
    <div className="rounded-lg bg-white/[0.03] px-1 py-2">
      <div className="truncate text-[10.5px] font-semibold uppercase text-text-3">{label}</div>
      <div className="truncate text-sm font-bold text-text-1">{value}</div>
    </div>
  );
}
