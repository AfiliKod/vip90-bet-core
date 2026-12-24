import { Navigate, useLocation } from 'react-router-dom';
import { useGameRouteTarget } from '../../hooks/useGameHref.js';

/**
 * Wraps a direct `/games/<slug>` route: when the tenant's game channel is a module's play route
 * (hooks/useGameHref.js), the visit is replaced by that route, query and hash kept; otherwise the
 * CORE launcher (`children`) renders unchanged. It sits outside ProtectedRoute: the other channel
 * has its own sign-in.
 */
export default function InhouseGameRoute({ gameId, children }) {
  const location = useLocation();
  const target = useGameRouteTarget(gameId);
  if (target === 'pending') return null;
  if (target !== `/games/${gameId}`) return <Navigate to={`${target}${location.search}${location.hash}`} replace />;
  return children;
}
