
import axios, {
  AxiosError,
  InternalAxiosRequestConfig,
  AxiosInstance,
} from 'axios';

import { useAuthStore } from '@/store/authStore';
import { apiBaseUrl, authBaseUrl, chatBaseUrl } from '@/config';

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
chatApiClient.interceptors.request.use(attachToken);

// Shared token refresh to avoid concurrent refresh requests
let refreshPromise: Promise<string> | null = null;

function refreshAccessToken(): Promise<string> {
  if (!refreshPromise) {
    refreshPromise = axios
      .post<{ accessToken: string }>(
        `${authBaseUrl}/refresh`,
        {},
        { withCredentials: true }
      )
      .then(({ data }) => {
        useAuthStore.getState().setAccessToken(data.accessToken);
        return data.accessToken;
      })
      .catch((error) => {
        useAuthStore.getState().logout();
        window.location.href = '/login';
        throw error;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
}

// Automatically refresh expired tokens
function attachRefreshInterceptor(client: AxiosInstance) {
  client.interceptors.response.use(
    (res) => res,
    async (error: AxiosError) => {
      const original = error.config as
        | (InternalAxiosRequestConfig & { _retry?: boolean })
        | undefined;

      if (
        error.response?.status === 401 &&
        original &&
        !original._retry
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
attachRefreshInterceptor(chatApiClient);

export default api;
export { authApiClient, chatApiClient };
