const authBaseUrl = import.meta.env.VITE_AUTH_BASE_URL ?? '/auth';
const apiBaseUrl = import.meta.env.VITE_API_BASE_URL ?? '/api';
const chatBaseUrl = import.meta.env.VITE_CHAT_BASE_URL ?? '/';
const socketBaseUrl = import.meta.env.VITE_SOCKET_BASE_URL ?? window.location.origin;

export { authBaseUrl, apiBaseUrl, chatBaseUrl, socketBaseUrl };
