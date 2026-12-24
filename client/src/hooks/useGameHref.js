// The shared in-house game link resolver (utils/gameRoute.js) bound to the installed modules and
// this tenant's product mode. Every component that links to an in-house game uses it, so a
// non-custodial tenant's entries reach its play route and a custodial tenant keeps `/games/<slug>`.
import { useCallback } from 'react';
import { extensions } from '../extensions/index.js';
import { useProductMode } from '../store/productMode.js';
import { resolveGameHref } from '../utils/gameRoute.js';

/** `href(path)`: the tenant's link target for a CORE game path (`/games/<slug>`); other paths unchanged. */
export function useGameHref() {
  const { ready, productMode, nonCustodial } = useProductMode();
  return useCallback(
    path => resolveGameHref(extensions, path, { ready, productMode, nonCustodial }),
    [ready, productMode, nonCustodial],
  );
}

/**
 * Route state of a direct `/games/<slug>` visit: 'pending' while an installed module could still move
 * it (the mode is not known yet), else the target path (equal to the visited path when it stays).
 */
export function useGameRouteTarget(slug) {
  const { ready, productMode, nonCustodial } = useProductMode();
  if (extensions.hasGameRoutes() && !ready) return 'pending';
  return extensions.gamePath(slug, { ready, productMode, nonCustodial });
}
