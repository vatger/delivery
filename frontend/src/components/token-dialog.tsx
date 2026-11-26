import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api, type User } from '@/lib/auth';

/** Creates / revokes the plugin token that ties the user's EuroScope plugin to their login. */
export function TokenDialog({ open, user, onClose, onChanged }: { open: boolean; user: User; onClose(): void; onChanged(): void }) {
  const [token, setToken] = useState<string>();
  const [error, setError] = useState<string>();
  // the backend this page comes from, so token and server always belong together (dev and prod each give their own pair)
  const server = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
  const commands = token ? [`.delivery server ${server}`, `.delivery token ${token}`] : [];

  const create = () =>
    api<{ token: string }>('/auth/token', { method: 'POST' })
      .then((r) => {
        setToken(r.token);
        onChanged();
      })
      .catch((e) => setError(e.message));
  const revoke = () =>
    api('/auth/token', { method: 'DELETE' })
      .then(() => {
        setToken(undefined);
        onChanged();
      })
      .catch((e) => setError(e.message));

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) return;
        setToken(undefined);
        setError(undefined);
        onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Plugin token</DialogTitle>
          <DialogDescription>
            The token ties the EuroScope plugin to your VATSIM login ({user.cid}). Enter it once in EuroScope and save the settings. Only
            you can see the token, right after creating it; a new token replaces the old one.
          </DialogDescription>
        </DialogHeader>
        {token ? (
          <div className="space-y-2">
            <p className="text-sm">Type both commands into the EuroScope command line, then save the EuroScope settings:</p>
            {commands.map((c) => (
              <div key={c} className="flex items-center gap-2">
                <code className="min-w-0 flex-1 rounded-md bg-muted px-3 py-2 font-mono text-sm break-all select-all">{c}</code>
                <Button variant="secondary" size="sm" onClick={() => navigator.clipboard.writeText(c)}>
                  Copy
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {user.tokenCreatedAt ? `Current token created ${new Date(user.tokenCreatedAt).toUTCString()}.` : 'No token yet.'}
          </p>
        )}
        {error && <p className="text-sm text-red-300">{error}</p>}
        <div className="flex justify-end gap-2">
          {user.tokenCreatedAt && (
            <Button variant="ghost" onClick={revoke}>
              Revoke
            </Button>
          )}
          <Button onClick={create}>{user.tokenCreatedAt ? 'Create new token' : 'Create token'}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
