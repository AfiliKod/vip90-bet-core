import { create } from 'zustand';
import api from '../services/api';

export { clientDemoDefault, shouldShowDemoBanner } from './demoEnvironmentModel.js';

/** Loads GET /api/demo/environment once (see demoEnvironmentModel.js). */
export const useDemoEnvironment = create((set, get) => ({
  server: null,
  status: 'idle', // idle | loading | ready | error
  load: async () => {
    if (get().status === 'loading' || get().status === 'ready') return;
    set({ status: 'loading' });
    try {
      const { data } = await api.get('/demo/environment');
      set({
        server: {
          homologation: data?.homologation === true,
          paymentsLocked: data?.paymentsLocked === true,
        },
        status: 'ready',
      });
    } catch {
      set({ status: 'error' });
    }
  },
}));
