import AgeGateScreen from './AgeGateScreen';
import { useAgeGateStore } from '../../services/ageGate';

/**
 * Shows the 18+ confirmation while a game launch waits on it (services/ageGate.js). Mounted once at the app
 * root, above every launcher (CORE's and module clients'), so whichever launch met the gate gets the same
 * screen; confirming retries that launch once, cancelling lets it fail with the original refusal.
 */
export default function AgeGateHost() {
  const request = useAgeGateStore((s) => s.request);
  const settle = useAgeGateStore((s) => s.settle);
  if (!request) return null;
  return (
    <div className="relative z-[70]" role="dialog" aria-modal="true">
      <AgeGateScreen
        key={request.id}
        gameName={request.gameName || undefined}
        onConfirmed={() => settle(true)}
        onCancel={() => settle(false)}
      />
    </div>
  );
}
