import { lazy, Suspense } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { useAuth } from './auth.tsx';
import { Layout } from './components/Layout.tsx';
import { Empty, ErrorNotice, Loading } from './components/ui.tsx';
import { ApiError } from './api/client.ts';
import { useI18n } from './i18n/index.tsx';
import { Agents } from './pages/Agents.tsx';
import { Approvals } from './pages/Approvals.tsx';
import { NoOrganization, Setup, SignIn } from './pages/Auth.tsx';
import { Connections } from './pages/Connections.tsx';
import { Dashboard } from './pages/Dashboard.tsx';
import { Documents } from './pages/Documents.tsx';
import { Knowledge } from './pages/Knowledge.tsx';
import { Runs } from './pages/Runs.tsx';
import { Settings } from './pages/Settings.tsx';
import { Templates } from './pages/Templates.tsx';
import { Tools } from './pages/Tools.tsx';
import { Workflows } from './pages/Workflows.tsx';

// The canvas is the largest part of the program, so it is loaded when it is needed.
const EditorPage = lazy(() => import('./editor/EditorPage.tsx'));
const RunPage = lazy(() => import('./pages/RunPage.tsx'));

function NotFound() {
  const { t } = useI18n();
  return (
    <Empty action={<Link to="/">{t('common.home')}</Link>}>
      <strong>{t('common.notFound')}</strong>
    </Empty>
  );
}

export function App() {
  const { state, me, refresh } = useAuth();
  if (state === 'loading') return <Loading />;
  if (state === 'failed') return <div className="auth"><ErrorNotice error={new ApiError(0, 'network', '')} retry={() => void refresh()} /></div>;
  if (state === 'setup') return <Setup />;
  if (state === 'signed-out' || !me) return <SignIn />;
  if (!me.organization) return <NoOrganization />;
  return (
    <BrowserRouter>
      {/* The key: everything of the earlier organisation goes away when the organisation changes. */}
      <Layout key={me.organization.id}>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/workflows" element={<Workflows />} />
            <Route path="/workflows/:id" element={<EditorPage />} />
            <Route path="/templates" element={<Templates />} />
            <Route path="/runs" element={<Runs />} />
            <Route path="/runs/:id" element={<RunPage />} />
            <Route path="/approvals" element={<Approvals />} />
            <Route path="/approvals/:id" element={<Approvals />} />
            <Route path="/agents" element={<Agents />} />
            <Route path="/knowledge" element={<Knowledge />} />
            <Route path="/documents" element={<Documents />} />
            <Route path="/tools" element={<Tools />} />
            <Route path="/connections" element={<Connections />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </Layout>
    </BrowserRouter>
  );
}
