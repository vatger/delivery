import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AdminPage } from '@/components/admin-page';
import { LoginScreen } from '@/components/login-screen';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useMe } from '@/lib/auth';
import App from './App';
import '@fontsource-variable/roboto-mono';
import './index.css';

function Root() {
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
