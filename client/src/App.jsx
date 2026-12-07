import { Suspense, lazy, useState } from 'react';
import { verifyWorkspaceToken } from '@/utils/api.js';
import { Route, Routes } from 'react-router-dom';
import LoadingOverlay from '@/components/ui/LoadingOverlay.jsx';
import ErrorBoundary from '@/components/ui/ErrorBoundary.jsx';
import ToastViewport from '@/components/ui/ToastViewport.jsx';
import SystemStatusBanner from '@/components/features/SystemStatusBanner.jsx';

const LandingPage = lazy(() => import('@/pages/LandingPage.jsx'));
const ResearchInterface = lazy(() => import('@/pages/ResearchInterface.jsx'));
const Analytics = lazy(() => import('@/pages/Analytics.jsx'));

function RouteFallback() {
  return (
    <div className="app-shell token-bg token-text flex min-h-screen items-center justify-center px-6">
      <div className="w-full max-w-xl">
        <LoadingOverlay message="Loading page..." steps={['Preparing route bundle', 'Loading data context', 'Rendering interface']} />
      </div>
    </div>
  );
}

export default function App() {
  const [unlocked, setUnlocked] = useState(!import.meta.env.PROD);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!unlocked) {
    return (
      <main className="app-shell token-bg token-text flex min-h-screen items-center justify-center px-6">
        <form className="w-full max-w-md space-y-4" onSubmit={async event => {
          event.preventDefault();
          if (busy) return;
          setBusy(true);
          setError('');
          try {
            await verifyWorkspaceToken(token);
            setToken('');
            setUnlocked(true);
          } catch {
            setError('Unable to unlock workspace. Check the access token or contact the operator.');
          } finally {
            setBusy(false);
          }
        }}>
          <h1 className="text-2xl font-semibold">Unlock research workspace</h1>
          <p>This private workspace requires an operator access token.</p>
          <label htmlFor="workspace-token" className="block">Access token</label>
          <input id="workspace-token" type="password" required autoComplete="off" value={token} onChange={event => setToken(event.target.value)} className="w-full rounded border p-3 text-black" />
          {error && <p role="alert">{error}</p>}
          <button disabled={busy} className="rounded border px-4 py-2" type="submit">{busy ? 'Checking…' : 'Unlock'}</button>
        </form>
      </main>
    );
  }

  return (
    <ErrorBoundary>
      <SystemStatusBanner />
      <ToastViewport />
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/app" element={<LandingPage />} />
          <Route path="/research" element={<LandingPage />} />
          <Route path="/research/:sessionId" element={<ResearchInterface />} />
          <Route path="/analytics" element={<Analytics />} />
          <Route path="/analytics/:sessionId" element={<Analytics />} />
          <Route path="*" element={<LandingPage />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}
