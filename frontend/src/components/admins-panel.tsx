import { Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/auth';
import { cn } from '@/lib/utils';
import { Card, Chip, Confirm, DetailHead, input, ListItem, MasterDetail } from './admin/parts';

interface Admin {
  cid: string;
  name: string;
  addedBy: string;
  addedAt: string;
}

/** Admin list: add and remove CIDs. ADMIN_CIDS in the backend environment only fills it while it is empty. */
export function AdminsPanel({ me }: { me: string }) {
  const [admins, setAdmins] = useState<Admin[]>([]);
  const [cid, setCid] = useState('');
  const [adding, setAdding] = useState(false);
  const [sel, setSel] = useState<string>();
  const [search, setSearch] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string>();

  const run = useCallback(
    (url: string, method?: string, body?: unknown) =>
      api<{ admins: Admin[] }>(url, { method, body })
        .then((d) => {
          setAdmins(d.admins);
          setError(undefined);
          return true;
        })
        .catch((e) => {
          setError(e.message);
          return false;
        }),
    [],
  );
  useEffect(() => {
    run('/api/admin/admins');
  }, [run]);

  const q = search.trim().toLowerCase();
  const shown = admins.filter((a) => !q || a.cid.includes(q) || a.name.toLowerCase().includes(q));
  const current = admins.find((a) => a.cid === sel) ?? admins[0];

  return (
    <MasterDetail
      side={
        <>
          <div className="flex flex-col gap-2 border-b p-3">
            <div className="flex items-center justify-between">
              <b>Admins</b>
              <Button variant="outline" size="sm" onClick={() => setAdding(!adding)}>
                <Plus className="size-4" /> Add admin
              </Button>
            </div>
            <input
              className={cn(input, 'w-full')}
              placeholder="Search CID or name"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          {adding && (
            <form
              className="m-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const c = cid.trim();
                run('/api/admin/admins', 'POST', { cid: c }).then((ok) => {
                  if (!ok) return;
                  setCid('');
                  setAdding(false);
                  setSel(c);
                });
              }}
            >
              <input
                className={cn(input, 'w-28 font-mono')}
                placeholder="CID"
                value={cid}
                onChange={(e) => setCid(e.target.value)}
                aria-label="CID of the new admin"
              />
              <Button type="submit" variant="outline" size="sm" disabled={!cid.trim()}>
                Add
              </Button>
            </form>
          )}
          {error && <p className="px-3 text-xs text-red-300">{error}</p>}
          <div className="min-h-0 flex-1 overflow-auto p-2">
            {shown.map((a) => (
              <ListItem
                key={a.cid}
                active={a.cid === current?.cid}
                title={<span className="font-mono">{a.cid}</span>}
                right={a.cid === me && <Chip tone="info">you</Chip>}
                sub={a.name || 'not logged in yet'}
                onClick={() => {
                  setSel(a.cid);
                  setConfirm(false);
                }}
              />
            ))}
            {shown.length === 0 && <p className="p-2 text-sm text-muted-foreground">No admin matches.</p>}
          </div>
          <p className="border-t p-3 text-xs text-muted-foreground">
            The last admin cannot be removed. ADMIN_CIDS in the backend .env only fills this list while it is empty.
          </p>
        </>
      }
    >
      {current ? (
        <>
          <DetailHead title={<span className="font-mono">{current.cid}</span>}>
            {current.cid === me && <Chip tone="info">you</Chip>}
            <span className="flex-1" />
            <Button variant="ghost" size="sm" className="text-red-300" disabled={admins.length < 2} onClick={() => setConfirm(true)}>
              <Trash2 className="size-4" /> Remove admin
            </Button>
          </DetailHead>
          {confirm && (
            <Confirm
              text={
                <>
                  Remove <b className="font-mono">{current.cid}</b> {current.name && `(${current.name}) `}as admin?{' '}
                  {current.cid === me && 'This is you: you lose access to this page. '}They can log in again but not edit configs.
                </>
              }
              action="Remove admin"
              onNo={() => setConfirm(false)}
              onYes={() => run(`/api/admin/admins/${current.cid}`, 'DELETE').then(() => setConfirm(false))}
            />
          )}
          <div className="px-5 py-4">
            <Card title="Details">
              <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
                <dt className="text-muted-foreground">Name</dt>
                <dd>{current.name || <span className="text-muted-foreground">not logged in yet (filled at the next login)</span>}</dd>
                <dt className="text-muted-foreground">Added by</dt>
                <dd>{current.addedBy === 'env' ? 'env seed (ADMIN_CIDS)' : current.addedBy}</dd>
                <dt className="text-muted-foreground">Added</dt>
                <dd>{current.addedAt.replace('T', ' ').slice(0, 16)}z</dd>
              </dl>
            </Card>
            {admins.length < 2 && <p className="text-sm text-amber-300">The only admin cannot be removed. Add another one first.</p>}
          </div>
        </>
      ) : (
        <p className="p-6 text-muted-foreground">No admins yet.</p>
      )}
    </MasterDetail>
  );
}
