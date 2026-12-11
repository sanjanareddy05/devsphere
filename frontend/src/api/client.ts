
import axios, {
  AxiosError,
  InternalAxiosRequestConfig,
  AxiosInstance,
} from 'axios';

import { useAuthStore } from '@/store/authStore';
import { apiBaseUrl, authBaseUrl, chatBaseUrl } from '@/config';
import {
  getAuthEpoch,
  getFreshAccessToken,
  withRefreshLock,
} from '@/authCoordination';

function createClient(baseURL: string) {
  return axios.create({ baseURL, withCredentials: true });
}

const api = createClient(apiBaseUrl);
const authApiClient = createClient(authBaseUrl);
const chatApiClient = createClient(chatBaseUrl);

// Attach access token to authenticated requests
function attachToken(config: InternalAxiosRequestConfig) {
  const token = useAuthStore.getState().accessToken;

  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  return config;
}

api.interceptors.request.use(attachToken);
authApiClient.interceptors.request.use(attachToken);
chatApiClient.interceptors.request.use(attachToken);

// Shared token refresh to avoid concurrent refresh requests
let refreshPromise: Promise<string> | null = null;

export function refreshAccessToken(redirectOnFailure = true): Promise<string> {
  if (!refreshPromise) {
    const refreshEpoch = getAuthEpoch();
    refreshPromise = withRefreshLock(async () => {
      if (refreshEpoch !== getAuthEpoch()) {
        throw new Error('Authentication ended while waiting to refresh');
      }
      const coordinatedToken = getFreshAccessToken();
      if (coordinatedToken) return coordinatedToken;
      const { data } = await axios.post<{ accessToken: string }>(
        `${authBaseUrl}/refresh`,
        {},
        { withCredentials: true }
      );
      return data.accessToken;
    }).then((token) => {
      if (refreshEpoch !== getAuthEpoch()) {
        throw new Error('Authentication ended while refreshing');
      }
      useAuthStore.getState().setAccessToken(token);
      return token;
    })
      .catch((error) => {
        useAuthStore.getState().logout(false);
        if (redirectOnFailure) window.location.href = '/login';
        throw error;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
}

// Automatically refresh expired tokens
function attachRefreshInterceptor(client: AxiosInstance, excludeAuthEndpoints = false) {
  client.interceptors.response.use(
    (res) => res,
    async (error: AxiosError) => {
      const original = error.config as
        | (InternalAxiosRequestConfig & { _retry?: boolean })
        | undefined;
      const isAuthEndpoint = excludeAuthEndpoints
        && Boolean(original?.url && /^\/(register|login|refresh|logout)(\?|$)/.test(original.url));

      if (
        error.response?.status === 401 &&
        original &&
        !original._retry &&
        !isAuthEndpoint
      ) {
        original._retry = true;

        const currentToken = useAuthStore.getState().accessToken;

        const token =
          currentToken &&
          original.headers.Authorization !== `Bearer ${currentToken}`
            ? currentToken
            : await refreshAccessToken();

        original.headers.Authorization = `Bearer ${token}`;

        return client(original);
      }

      return Promise.reject(error);
    }
  );
}

attachRefreshInterceptor(api);
attachRefreshInterceptor(authApiClient, true);
attachRefreshInterceptor(chatApiClient);

export default api;
export { authApiClient, chatApiClient };
