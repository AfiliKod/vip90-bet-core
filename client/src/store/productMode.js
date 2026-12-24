// client/src/store/productMode.js
//
// Single client source of truth for the product mode. It is fed by the public
// GET /api/modules response that App.jsx already loads (moduleStore):
// `productMode` + `disabledApiPrefixes` (the server's CUSTODIAL_PREFIXES in
// non-custodial mode, empty in custodial mode).
//
// Custodial installs never lose screens: while the request is pending, after an
// error or a timeout, and on a `custodial` answer every screen is shown. Only a
// successful response saying `noncustodial` hides custodial-only UI (a brief
// appearance before that response is accepted in non-custodial mode).
import { useCallback, useEffect } from 'react';
import { useModuleStore } from './moduleStore.js';
import { isFeatureDisabled } from '../utils/custodialFeatures.js';

function useEnsureLoaded() {
  const loaded = useModuleStore(s => s.loaded);
  const fetch = useModuleStore(s => s.fetch);
  useEffect(() => {
    if (!loaded) fetch();
  }, [loaded, fetch]);
  return loaded;
}

/** { ready, productMode: 'custodial'|'noncustodial'|null, nonCustodial, isDisabled(feature) } */
export function useProductMode() {
  const ready = useEnsureLoaded();
  const productMode = useModuleStore(s => s.productMode ?? null);
  const disabled = useModuleStore(s => s.disabledApiPrefixes);
  const isDisabled = useCallback((feature) => isFeatureDisabled(feature, disabled), [disabled]);
  return { ready, productMode, nonCustodial: productMode === 'noncustodial', isDisabled };
}

/**
 * State of one custodial-only feature (CUSTODIAL_FEATURES key or prefix array):
 * 'disabled' only after a successful non-custodial answer, 'enabled' otherwise
 * (pending, error and custodial included).
 */
export function useCustodialFeature(feature) {
  useEnsureLoaded();
  const disabled = useModuleStore(s => s.disabledApiPrefixes);
  return isFeatureDisabled(feature, disabled) ? 'disabled' : 'enabled';
}
