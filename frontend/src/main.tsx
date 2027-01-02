import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AdminPage } from '@/components/admin-page';
import { LoginScreen } from '@/components/login-screen';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useMe } from '@/lib/auth';
import { ManualPage } from '@/manual/manual-page';
import { TutorialPage } from '@/tutorial/tutorial-page';
import App from './App';
import '@fontsource-variable/roboto-mono';
import './index.css';

function Root() {
  if (location.pathname.startsWith('/docs')) return <ManualPage />;
  if (location.pathname.startsWith('/tutorial')) return <TutorialPage />;
  return <Authed />;
}

function Authed() {
  const { user, provider, reload } = useMe();
  if (user === undefined) return null;
  if (!user) return <LoginScreen provider={provider} />;
  if (location.pathname.startsWith('/admin')) return <AdminPage user={user} />;
  return <App user={user} onUserChanged={reload} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider delayDuration={300}>
      <Root />
    </TooltipProvider>
  </StrictMode>,
);
