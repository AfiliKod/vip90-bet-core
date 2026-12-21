/**
 * Why an open igames session blocks a launch, and what a close attempt means
 * for the player (2026-12-15). The server's 409 SESSION_ACTIVE carries
 * `reason`: 'review' (staff must resolve the previous session; retrying does
 * nothing), 'in_progress' or 'provider' (the close is still running or the
 * provider did not answer; a retry a little later works).
 */
export function sessionBlockReason(error) {
  return error?.reason === 'review' ? 'review' : 'busy';
}

/**
 * Outcome of POST /igames/game/close for the "close and retry" button and the
 * in-house launcher: 'closed' (launch again), 'review' (held for staff),
 * 'busy' (try again shortly).
 */
export function closeOutcome(err) {
  if (!err) return 'closed';
  return err.response?.data?.error?.code === 'IGAMES_SESSION_NEEDS_RECONCILIATION' ? 'review' : 'busy';
}

/** True when a close brought money back to the platform balance. */
export function closeReturnedMoney(data) {
  return Number(data?.withdrawnAmount) > 0 || Number(data?.finalBalance) > 0;
}
