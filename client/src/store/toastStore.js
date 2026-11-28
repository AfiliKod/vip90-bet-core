import { create } from 'zustand';
import { toastMessage } from '../utils/toastMessage.js';
let id = 0;
export const useToastStore = create((set) => ({
  toasts: [],
  add: (msg, type = 'info') => {
    // msg bir API hata nesnesi ({ code, message }) olabilir; yalnız metin saklanır.
    const toast = { id: ++id, msg: toastMessage(msg), type };
    set(s => ({ toasts: [...s.toasts, toast] }));
    setTimeout(() => set(s => ({ toasts: s.toasts.filter(t => t.id !== toast.id) })), 3500);
  },
}));
