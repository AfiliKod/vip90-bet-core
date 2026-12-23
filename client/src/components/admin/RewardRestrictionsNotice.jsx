import { useTranslation } from '../../i18n';

/**
 * Noncustodial tenant notice of the tournament and promotion admin pages (`rewards` block of their list
 * responses, server/src/services/rewardRestrictions.js): why some options are hidden, and the existing
 * records players cannot use (listed with a warning; nothing is changed).
 * @param {{ rewards?: { noncustodial: boolean, unavailable: Array<{ id: string, title: string, reason: string }> },
 *   explanationKey: string, warningKey: string }} props
 */
export default function RewardRestrictionsNotice({ rewards, explanationKey, warningKey }) {
  const { t } = useTranslation();
  if (!rewards?.noncustodial) return null;
  const unavailable = rewards.unavailable || [];
  return (
    <div className="mb-4 space-y-3">
      <div className="flex items-start gap-3 rounded-xl border border-info/30 bg-info/5 p-4 text-xs text-text-2">
        <span className="material-symbols-outlined !text-[18px] text-info" aria-hidden="true">info</span>
        <p>{t(explanationKey)}</p>
      </div>
      {unavailable.length > 0 && (
        <div className="rounded-xl border border-warning/30 bg-warning/5 p-4 text-xs" role="alert">
          <div className="mb-2 flex items-center gap-2 font-extrabold text-warning">
            <span className="material-symbols-outlined !text-[18px]" aria-hidden="true">warning</span>
            {t(warningKey, { count: unavailable.length })}
          </div>
          <ul className="list-disc space-y-0.5 pl-5 text-text-2">
            {unavailable.map((item) => (
              <li key={item.id}>
                <span className="font-semibold text-text-1">{item.title}</span>
                {' · '}
                {t(`admin.rewardRestrictions.reason.${item.reason}`)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
