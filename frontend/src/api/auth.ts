import { authApiClient } from './client';
import { broadcastLogout, withRefreshLock } from '@/authCoordination';

export interface User {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  created_at?: string;
}

export interface AuthResponse {
  user: User;
  accessToken: string;
}

export const authApi = {
  register: (data: { email: string; password: string; name: string }) =>
    authApiClient.post<AuthResponse>('/register', data).then((r) => r.data),

  login: (data: { email: string; password: string }) =>
    authApiClient.post<AuthResponse>('/login', data).then((r) => r.data),

  logout: () => {
    broadcastLogout();
    return withRefreshLock(() => authApiClient.post('/logout').then((r) => r.data));
  },

  me: () => authApiClient.get<{ user: User }>('/me').then((r) => r.data.user),

  refresh: () =>
    authApiClient
      .post<{ accessToken: string }>('/refresh')
      .then((r) => r.data.accessToken),
};
