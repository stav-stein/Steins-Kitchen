import { create } from 'zustand';
import { api, setLoginRequiredHandler } from '../api/client';
import { useRecipeStore } from './useRecipeStore';

interface AuthStore {
  /** null until the server has answered. */
  signedIn: boolean | null;
  /** False in local development with no password set. */
  required: boolean;
  checkFailed: boolean;
  check: () => Promise<void>;
  login: (password: string) => Promise<void>;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthStore>(set => ({
  signedIn: null,
  required: false,
  checkFailed: false,

  check: async () => {
    set({ checkFailed: false });
    try {
      const { required, signedIn } = await api.auth.status();
      set({ required, signedIn });
    } catch {
      set({ checkFailed: true });
    }
  },

  login: async password => {
    await api.auth.login(password);
    set({ signedIn: true, required: true });
  },

  logout: async () => {
    await api.auth.logout();
    useRecipeStore.getState().clear();
    set({ signedIn: false });
  },
}));

setLoginRequiredHandler(() => useAuthStore.setState({ signedIn: false, required: true }));
