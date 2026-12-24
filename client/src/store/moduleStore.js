import { productModeState } from '../utils/custodialFeatures.js';
import { create } from 'zustand';
import api from '../services/api.js';

/**
 * M4 — Modül kullanılabilirlik durumu (istemci tarafı).
 *
 * GET /api/modules herkese açık uçtan bir kez çekilir. Bilinmeyen modül
 * (null/undefined) "açık" sayılır: sunum katmanı fail-open'dır, asıl zorlama
 * sunucu gate'lerinin 503'ündedir. Böylece geçici bir ağ hatası menüyü
 * yanlışlıkla gizlemez.
 */
// One request at a time: App.jsx and the gates that need the mode may all ask
// before the first answer arrives.
let inflight = null;

export const useModuleStore = create((set) => ({
  available: {},   // id -> boolean | undefined (undefined = bilinmiyor)
  loaded: false,
  // Product mode from the same response (store/productMode.js). Unknown or a
  // failed fetch counts as custodial: nothing is hidden.
  productMode: null,
  disabledApiPrefixes: [],
  fetch: () => {
    inflight ??= (async () => {
      try {
        const r = await api.get('/modules');
        const map = {};
        for (const m of r.data.modules ?? []) map[m.id] = m.available === true;
        set({ available: map, loaded: true, ...productModeState(r.data) });
      } catch {
        set({ loaded: true, ...productModeState(null) }); // fail-open
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  },
}));

export function isModuleAvailable(id) {
  return useModuleStore.getState().available[id] !== false;
}
