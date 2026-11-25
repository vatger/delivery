import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/auth';
import { cn } from '@/lib/utils';

interface Admin {
  cid: string;
  name: string;
  addedBy: string;
  addedAt: string;
}

/** Admin list: add and remove CIDs. ADMIN_CIDS in the backend environment only seeds it at start. */
export function AdminsPanel({ me }: { me: string }) {
  const [admins, setAdmins] = useState<Admin[]>([]);
  const [cid, setCid] = useState('');
  const [error, setError] = useState<string>();

  const run = useCallback(
    (url: string, method?: string, body?: unknown) =>
      api<{ admins: Admin[] }>(url, { method, body })
        .then((d) => {
          setAdmins(d.admins);
          setError(undefined);
        })
        .catch((e) => setError(e.message)),
    [],
  );
  useEffect(() => {
    run('/api/admin/admins');
  }, [run]);

  return (
    <div className="max-w-3xl space-y-3">
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run('/api/admin/admins', 'POST', { cid: cid.trim() }).then(() => setCid(''));
        }}
      >
        <h2 className="flex-1 text-base font-semibold">Admins</h2>
        <input
          className="w-32 rounded-md border bg-transparent px-2 py-1 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          placeholder="CID"
          value={cid}
          onChange={(e) => setCid(e.target.value)}
          aria-label="CID of the new admin"
        />
        <Button type="submit" variant="outline" size="sm" disabled={!cid.trim()}>
          Add admin
        </Button>
      </form>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <table className="w-full rounded-lg border text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <th className="p-2">CID</th>
            <th className="p-2">Name</th>
            <th className="p-2">Added by</th>
            <th className="p-2">Added</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {admins.map((a) => (
            <tr key={a.cid} className="border-t">
              <td className="p-2 font-mono">{a.cid}</td>
              <td className={cn('p-2', !a.name && 'text-muted-foreground')}>
                {a.name || 'not logged in yet'}
                {a.cid === me && ' (you)'}
              </td>
              <td className="p-2 text-muted-foreground">{a.addedBy === 'env' ? 'env seed' : a.addedBy}</td>
              <td className="p-2 text-muted-foreground">{a.addedAt.slice(0, 10)}</td>
              <td className="p-2 text-right">
                <Button variant="ghost" size="sm" disabled={admins.length < 2} onClick={() => run(`/api/admin/admins/${a.cid}`, 'DELETE')}>
                  Remove
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        The last admin cannot be removed. ADMIN_CIDS in the backend .env only seeds this list at start.
      </p>
    </div>
  );
}
