import { useTranslation } from '../../i18n';
import { SCOPE_STYLE } from '../../utils/tournaments.js';

export function ScopeBadge({ scope }) {
  const { t } = useTranslation();
  const s = SCOPE_STYLE[scope] || SCOPE_STYLE.all;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-black/30 px-2 py-0.5 text-[11px] font-bold text-white backdrop-blur">
      <span className="material-symbols-outlined !text-[14px]" aria-hidden="true">{s.icon}</span>
      {t(`tournaments.scope.${scope}`)}
    </span>
  );
}

export function PhaseBadge({ phase }) {
  const { t } = useTranslation();
  const tone = phase === 'running' ? 'bg-success/90 text-white'
    : phase === 'upcoming' ? 'bg-info/90 text-white'
      : 'bg-white/15 text-white';
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-extrabold uppercase ${tone}`}>
      {phase === 'running' && <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" aria-hidden="true" />}
      {t(`tournaments.phase.${phase}`)}
    </span>
  );
}

export function DemoBadge() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center rounded-full bg-warning/90 px-2 py-0.5 text-[11px] font-extrabold uppercase text-black" title={t('tournaments.demoHint')}>
      {t('tournaments.demo')}
    </span>
  );
}
