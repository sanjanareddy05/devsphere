const apiBaseUrl = import.meta.env.VITE_API_BASE_URL ?? '/';
const socketBaseUrl = import.meta.env.VITE_SOCKET_BASE_URL ?? window.location.origin;

export { apiBaseUrl, socketBaseUrl };
