// client/src/components/admin/CustodialGate.jsx
//
// Hides custodial-only admin UI in non-custodial mode (store/productMode.js).
// The server already answers 410 CUSTODIAL_DISABLED there; these gates keep
// the screens from calling those APIs at all.
//
//  - <CustodialRoute feature="igames"><Page /></CustodialRoute> — route
//    element: the page, or a short "not available in this mode" panel once a
//    successful response says non-custodial.
//  - <CustodialOnly feature="igames">…</CustodialOnly> — inline: renders its
//    children unless the mode is known to be non-custodial, `fallback` then.
// Pending, error and timeout all mean "show" (custodial installs never lose screens).
import { Link } from 'react-router-dom';
import { useTranslation } from '../../i18n/I18nProvider.jsx';
import { useCustodialFeature } from '../../store/productMode.js';

export function CustodialOnly({ feature, children, fallback = null }) {
  const state = useCustodialFeature(feature);
  return state === 'enabled' ? children : fallback;
}

export function CustodialUnavailable({ compact = false }) {
  const { t } = useTranslation();
  if (compact) {
    return (
      <p className="text-text-3 text-sm" data-testid="custodial-unavailable">
        {t('admin.productMode.moduleUnavailable')}
      </p>
    );
  }
  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 py-5 sm:px-6" data-testid="custodial-unavailable">
      <div className="mx-auto max-w-md rounded-xl border border-white/10 bg-bg-card p-6 text-center">
        <span className="material-symbols-outlined !text-[32px] text-text-3/60" aria-hidden="true">block</span>
        <h2 className="mt-2 text-base font-extrabold text-text-1">{t('admin.productMode.unavailableTitle')}</h2>
        <p className="mt-1 text-sm text-text-3">{t('admin.productMode.unavailableBody')}</p>
        <Link to="/admin" className="mt-4 inline-block text-sm font-bold text-primary hover:underline">
          {t('admin.productMode.backToDashboard')}
        </Link>
      </div>
    </div>
  );
}

export function CustodialRoute({ feature, children }) {
  const state = useCustodialFeature(feature);
  return state === 'disabled' ? <CustodialUnavailable /> : children;
}
