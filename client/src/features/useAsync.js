import { useEffect, useRef, useState } from 'react';
import { normalizeApiError } from './apiErrors.js';

/**
 * Loads data for `key` (any string that changes when the request should run
 * again). Every new key aborts the previous request, so a slow early answer
 * can never overwrite a newer one. State is derived from the key instead of
 * being reset inside the effect: while a new key loads, `status` is
 * 'loading' and `previous` still holds the last good data (no layout jump).
 *
 * `load(signal)` must honour the AbortSignal (axios `signal`, adapter `signal`).
 */
export function useAsync(key, load) {
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; });
  const [state, setState] = useState({ key: null, status: 'idle', data: undefined, error: null });

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve()
      .then(() => loadRef.current(controller.signal))
      .then(data => { if (!controller.signal.aborted) setState({ key, status: 'ready', data, error: null }); })
      .catch(err => {
        const error = normalizeApiError(err);
        if (error.kind === 'cancelled' || controller.signal.aborted) return;
        setState(s => ({ key, status: 'error', data: undefined, error, previous: s.data }));
      });
    return () => controller.abort();
  }, [key]);

  const current = state.key === key;
  return {
    status: current ? state.status : 'loading',
    data: current ? state.data : undefined,
    error: current ? state.error : null,
    previous: state.data,
  };
}
