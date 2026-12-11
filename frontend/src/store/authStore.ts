import { create } from 'zustand';
import { User } from '@/api/auth';
import {
  broadcastAccessToken,
  broadcastLogout,
  subscribeToAuthMessages,
} from '@/authCoordination';

interface AuthState {
  user: User | null;
  accessToken: string | null;
  isAuthenticated: boolean;
  setAuth: (user: User, token: string) => void;
  setAccessToken: (token: string) => void;
  logout: (broadcast?: boolean) => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  accessToken: null,
  isAuthenticated: false,

  setAuth: (user, accessToken) => {
    broadcastAccessToken(accessToken);
    set({ user, accessToken, isAuthenticated: true });
  },

  setAccessToken: (accessToken) => {
    broadcastAccessToken(accessToken);
    set({ accessToken });
  },

  logout: (broadcast = true) => {
    if (broadcast) broadcastLogout();
    set({ user: null, accessToken: null, isAuthenticated: false });
  },
}));

subscribeToAuthMessages((message) => {
  if (message.type === 'access-token') {
    useAuthStore.setState({ accessToken: message.token });
    return;
  }
  useAuthStore.setState({ user: null, accessToken: null, isAuthenticated: false });
});
