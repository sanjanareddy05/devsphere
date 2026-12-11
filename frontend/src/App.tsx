import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import LoginPage from '@/pages/LoginPage';
import RegisterPage from '@/pages/RegisterPage';
import WorkspacePage from '@/pages/WorkspacePage';
import AcceptInvitePage from '@/pages/AcceptInvitePage';
import ProtectedRoute from '@/components/ProtectedRoute';
import { useAuthStore } from '@/store/authStore';
import { authApi } from '@/api/auth';
import { refreshAccessToken } from '@/api/client';

export default function App() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [sessionReady, setSessionReady] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const accessToken = await refreshAccessToken(false);
        useAuthStore.getState().setAccessToken(accessToken);
        const user = await authApi.me();
        useAuthStore.getState().setAuth(user, accessToken);
      } catch {
        useAuthStore.getState().logout();
      } finally {
        if (active) setSessionReady(true);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  if (!sessionReady) {
    return <div className="min-h-screen flex items-center justify-center bg-surface-900 text-slate-400">Restoring session…</div>;
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={isAuthenticated ? <Navigate to="/" replace /> : <LoginPage />} />
        <Route path="/register" element={isAuthenticated ? <Navigate to="/" replace /> : <RegisterPage />} />
        <Route path="/accept-invite" element={<AcceptInvitePage />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/" element={<WorkspacePage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
