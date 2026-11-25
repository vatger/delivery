import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AirportsTab } from '@/components/admin/airports-tab';
import type { ListResponse } from '@/components/admin/types';
import { AdminsPanel } from '@/components/admins-panel';
import { AuditLog } from '@/components/audit-log';
import { DclEditor } from '@/components/dcl-editor';
import { Button } from '@/components/ui/button';
import { api, type User } from '@/lib/auth';
import { cn } from '@/lib/utils';

type Tab = 'airports' | 'pdc' | 'admins' | 'log';

const TABS: [Tab, string][] = [
  ['airports', 'Airports'],
  ['pdc', 'PDC texts'],
  ['admins', 'Admins'],
  ['log', 'Log'],
];

/** Admin area: every tab is a list on the left and the detail on the right. */
export function AdminPage({ user }: { user: User }) {
  const [list, setList] = useState<ListResponse>();
  const [loadError, setLoadError] = useState<string>();
  const [tab, setTab] = useState<Tab>('airports');

  const reload = useCallback(
    () =>
      api<ListResponse>('/api/admin/configs')
        .then(setList)
        .catch((e) => setLoadError(e.message)),
    [],
  );
  useEffect(() => {
    reload();
  }, [reload]);

  if (!user.admin) return <p className="p-6 text-muted-foreground">Admins only. Your CID {user.cid} is not an admin.</p>;
  if (loadError) return <p className="p-6 text-red-300">{loadError}</p>;

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center gap-4 border-b px-4 py-2.5">
        <Button variant="ghost" size="sm" asChild>
          <a href="/">
            <ArrowLeft className="size-4" /> Flight list
          </a>
        </Button>
        <h1 className="font-mono text-lg font-semibold tracking-wider">Admin</h1>
        {list && (
          <span className="text-sm text-muted-foreground">
            current AIRAC {list.airac.current.ident} since {list.airac.current.date}
          </span>
        )}
      </header>
      <nav className="flex gap-1 border-b px-4">
        {TABS.map(([key, title]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm',
              tab === key ? 'border-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {title}
          </button>
        ))}
      </nav>
      <div className="flex min-h-0 flex-1 flex-col">
        {tab === 'airports' ? (
          <AirportsTab list={list} reload={reload} goPdc={() => setTab('pdc')} />
        ) : tab === 'pdc' ? (
          <DclEditor airports={Object.keys(list?.airports ?? {})} onSaved={reload} />
        ) : tab === 'admins' ? (
          <AdminsPanel me={user.cid} />
        ) : (
          <AuditLog />
        )}
      </div>
    </div>
  );
}
