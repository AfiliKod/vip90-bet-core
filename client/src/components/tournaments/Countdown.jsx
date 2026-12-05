import { useEffect, useState } from 'react';
import { useTranslation } from '../../i18n';
import { countdownTarget, formatCountdown } from '../../utils/tournaments.js';

/** "Ends in 1d 02:03:04" / "Starts in …" / "Finished", ticking every second. */
export default function Countdown({ item, className = '', compact = false }) {
  const { t } = useTranslation();
  const target = countdownTarget(item);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!target) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [target]);
  if (!target) {
    const label = item?.phase === 'cancelled' ? t('tournaments.phase.cancelled') : t('tournaments.phase.finished');
    return <span className={className}>{label}</span>;
  }
  const left = target - now;
  const label = item.phase === 'upcoming' ? t('tournaments.startsIn') : t('tournaments.endsIn');
  return (
    <span className={className}>
      {!compact && <span className="opacity-70 mr-1">{label}</span>}
      <span className="font-mono font-bold tabular-nums">{left > 0 ? formatCountdown(left, t('tournaments.daySuffix')) : '00:00:00'}</span>
    </span>
  );
}
