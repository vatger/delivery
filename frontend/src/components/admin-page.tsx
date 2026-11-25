import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AdminsPanel } from '@/components/admins-panel';
import { AuditLog } from '@/components/audit-log';
import { DclEditor } from '@/components/dcl-editor';
import { Button } from '@/components/ui/button';
import { api, type User } from '@/lib/auth';
import { cn } from '@/lib/utils';

interface VersionInfo {
  id: string;
  wef: string;
  airac: string;
  updatedBy: string;
  updatedAt: string;
  comment: string;
}

interface Airac {
  ident: string;
  date: string;
}

interface ListResponse {
  airports: Record<string, { activeId: string | null; versions: VersionInfo[]; live: { source: string } | null }>;
  apron: Record<string, { updatedBy: string; updatedAt: string } | null>;
  /** name of the PDC text the airport is listed in */
  dcl: Record<string, string | null>;
  airac: { current: Airac; next: Airac[] };
}

/** What the editor shows: an existing version (id) or a new one not saved yet. */
interface Draft {
  /** sid: vSID airport config version; apron: apron frequencies by stand (one per airport, no WEF) */
  kind: 'sid' | 'apron';
  icao: string;
  id?: string;
  wef: string;
  comment: string;
  text: string;
}

/** Smallest valid airport config, the start for an airport without any version. */
const TEMPLATE = { elevation: 0, runways: '', transAlt: 5000, maxInitialClimb: 5000, sids: {} };

const input = 'rounded-md border bg-transparent px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-ring';
const fmt = (iso: string) => `${iso.replace('T', ' ').slice(0, 16)}Z`;

/** Airport config versions: view, edit, validate, and prepare versions for a future AIRAC with their WEF. */
export function AdminPage({ user }: { user: User }) {
  const [list, setList] = useState<ListResponse>();
  const [draft, setDraft] = useState<Draft>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [loadError, setLoadError] = useState<string>();
  /** airports added here that have nothing stored yet */
  const [added, setAdded] = useState<string[]>([]);
  const [newIcao, setNewIcao] = useState('');
  /** the PDC text editor or the audit log is open instead of a draft */
  const [panel, setPanel] = useState<'pdc' | 'admins' | 'log'>();
  useEffect(() => {
    if (draft) setPanel(undefined);
  }, [draft]);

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

  const open = (icao: string, id: string) =>
    api<{ wef: string; comment: string; config: unknown }>(`/api/admin/configs/${icao}/${id}`)
      .then((v) => {
        setDraft({ kind: 'sid', icao, id, wef: v.wef, comment: v.comment, text: JSON.stringify(v.config, null, 2) });
        setMessage(undefined);
      })
      .catch((e) => setMessage({ text: e.message, error: true }));

  const openApron = (icao: string) =>
    api<{ config: unknown }>(`/api/admin/configs/apron/${icao}`)
      .then((v) => {
        setDraft({ kind: 'apron', icao, wef: '', comment: '', text: JSON.stringify(v.config, null, 2) });
        setMessage(undefined);
      })
      .catch((e) => setMessage({ text: e.message, error: true }));

  /** WEF for a new version: now for an airport without versions (it applies right away), else the next AIRAC. */
  const newWef = (icao: string) =>
    list?.airports[icao]?.versions.length ? `${list.airac.next[0].date}T00:00:00.000Z` : new Date().toISOString();

  const newSid = (icao: string) => {
    setDraft({ kind: 'sid', icao, wef: newWef(icao), comment: 'new airport', text: JSON.stringify(TEMPLATE, null, 2) });
    setMessage({ text: 'Template for a new airport. Paste a whole vSID file instead if you have one – the airport is taken out of it.' });
  };

  const takeLive = (icao: string) =>
    api<{ source: string; config: unknown }>(`/api/admin/configs/live/${icao}`)
      .then((v) => {
        setDraft({ kind: 'sid', icao, wef: newWef(icao), comment: `from vSID ${v.source}`, text: JSON.stringify(v.config, null, 2) });
        setMessage({ text: 'The vSID config a plugin sends right now. Check the WEF, then save it as a version.' });
      })
      .catch((e) => setMessage({ text: e.message, error: true }));

  const parse = (): unknown => {
    try {
      const json = JSON.parse(draft!.text);
      // a whole vSID file { "EDDK": { ... } } was pasted: take the airport out of it
      if (draft!.kind === 'sid' && json && typeof json === 'object' && Object.keys(json).length === 1 && draft!.icao in json)
        return json[draft!.icao];
      return json;
    } catch (e) {
      setMessage({ text: `Not valid JSON: ${(e as Error).message}`, error: true });
      return undefined;
    }
  };

  const validate = async () => {
    const config = parse();
    if (config === undefined) return;
    try {
      const r =
        draft!.kind === 'apron'
          ? await api<{ ok: boolean; errors: string[] }>(`/api/admin/configs/apron/${draft!.icao}`, {
              method: 'POST',
              body: { config, validateOnly: true },
            })
          : await api<{ ok: boolean; errors: string[] }>('/api/admin/configs/validate', {
              method: 'POST',
              body: { icao: draft!.icao, config },
            });
      setMessage(r.ok ? { text: 'Config is valid.' } : { text: r.errors.join('\n'), error: true });
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    }
  };

  const save = async () => {
    const config = parse();
    if (config === undefined) return;
    if (draft!.kind === 'apron') {
      try {
        await api(`/api/admin/configs/apron/${draft!.icao}`, { method: 'POST', body: { config } });
        setMessage({ text: 'Saved. Flight labels update right away.' });
        reload();
      } catch (e) {
        setMessage({ text: (e as Error).message, error: true });
      }
      return;
    }
    if (Number.isNaN(Date.parse(draft!.wef)))
      return setMessage({ text: 'WEF must be a UTC date and time like 2026-11-27T00:00:00Z.', error: true });
    try {
      const { id } = await api<{ id: string }>(`/api/admin/configs/${draft!.icao}`, {
        method: 'POST',
        body: { wef: new Date(draft!.wef).toISOString(), comment: draft!.comment, config },
      });
      setDraft({ ...draft!, id });
      setMessage({ text: `Saved as version ${id}.` });
      reload();
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    }
  };

  const remove = async () => {
    if (!draft?.id || !confirm(`Delete version ${draft.id} of ${draft.icao}? A copy stays in the history folder.`)) return;
    try {
      await api(`/api/admin/configs/${draft.icao}/${draft.id}`, { method: 'DELETE' });
      setDraft(undefined);
      setMessage({ text: 'Deleted.' });
      reload();
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    }
  };

  if (!user.admin) return <p className="p-6 text-muted-foreground">Admins only. Your CID {user.cid} is not an admin.</p>;
  if (loadError) return <p className="p-6 text-red-300">{loadError}</p>;

  const activeId = draft && list?.airports[draft.icao]?.activeId;
  const wefTime = draft ? Date.parse(draft.wef) : NaN;

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center gap-4 border-b px-4 py-2.5">
        <Button variant="ghost" size="sm" asChild>
          <a href="/">
            <ArrowLeft className="size-4" /> Flight list
          </a>
        </Button>
        <h1 className="font-mono text-lg font-semibold tracking-wider">Airport configs</h1>
        {list && (
          <span className="text-sm text-muted-foreground">
            current AIRAC {list.airac.current.ident} since {list.airac.current.date}
          </span>
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        <nav className="w-80 shrink-0 overflow-auto border-r p-3 text-sm">
          <form
            className="mb-4 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const icao = newIcao.trim().toUpperCase();
              if (!/^[A-Z]{4}$/.test(icao)) return setMessage({ text: 'ICAO must be four letters.', error: true });
              if (!list?.airports[icao] && !added.includes(icao)) setAdded([...added, icao]);
              setNewIcao('');
            }}
          >
            <input
              className={cn(input, 'w-24 font-mono uppercase')}
              placeholder="ICAO"
              maxLength={4}
              value={newIcao}
              onChange={(e) => setNewIcao(e.target.value)}
              aria-label="ICAO of the airport to add"
            />
            <Button type="submit" variant="outline" size="sm">
              Add airport
            </Button>
          </form>
          {(
            [
              ['pdc', 'PDC texts', 'datalink clearance texts and their airports'],
              ['admins', 'Admins', 'who may edit configs'],
              ['log', 'Log', 'who did what, by day; today live'],
            ] as const
          ).map(([key, title, hint]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setDraft(undefined);
                setPanel(key);
              }}
              className={cn(
                'mb-2 w-full rounded-md px-2 py-1.5 text-left last-of-type:mb-4 hover:bg-muted',
                panel === key && 'bg-muted ring-1 ring-border',
              )}
            >
              {title}
              <span className="block truncate text-xs text-muted-foreground">{hint}</span>
            </button>
          ))}
          {list &&
            [
              ...Object.entries(list.airports),
              ...added.filter((i) => !list.airports[i]).map((i) => [i, { activeId: null, versions: [], live: null }] as const),
            ].map(([icao, a]) => (
              <section key={icao} className="mb-4">
                <h2 className="mb-1 flex items-baseline gap-2 font-mono font-semibold">
                  {icao}
                  <span className="font-sans text-xs font-normal text-muted-foreground">
                    {a.live ? 'live vSID config in use' : a.activeId ? 'server config' : 'no SID config'}
                  </span>
                </h2>
                {a.live && (
                  <button
                    type="button"
                    onClick={() => takeLive(icao)}
                    className="mb-1 w-full rounded-md px-2 py-1.5 text-left text-sky-300 hover:bg-muted"
                    title={a.live.source}
                  >
                    Take over live vSID config
                    <span className="block truncate text-xs text-muted-foreground">sent by a plugin right now</span>
                  </button>
                )}
                {a.versions.length === 0 && (
                  <button
                    type="button"
                    onClick={() => newSid(icao)}
                    className={cn(
                      'mb-1 w-full rounded-md px-2 py-1.5 text-left hover:bg-muted',
                      draft?.kind === 'sid' && draft.icao === icao && !draft.id && 'bg-muted ring-1 ring-border',
                    )}
                  >
                    New SID config
                    <span className="block truncate text-xs text-muted-foreground">template or pasted vSID file</span>
                  </button>
                )}
                <ul className="space-y-1">
                  {[...a.versions].reverse().map((v) => {
                    const future = Date.parse(v.wef) > Date.now();
                    const active = v.id === a.activeId;
                    return (
                      <li key={v.id}>
                        <button
                          type="button"
                          onClick={() => open(icao, v.id)}
                          className={cn(
                            'w-full rounded-md px-2 py-1.5 text-left hover:bg-muted',
                            draft?.kind === 'sid' && draft.icao === icao && draft.id === v.id && 'bg-muted ring-1 ring-border',
                            !future && !active && 'text-muted-foreground',
                          )}
                        >
                          <span className="flex items-center gap-2">
                            <span className="font-mono">{fmt(v.wef)}</span>
                            {active && <span className="rounded bg-emerald-500/15 px-1.5 text-xs text-emerald-300">active</span>}
                            {future && <span className="rounded bg-sky-500/15 px-1.5 text-xs text-sky-300">AIRAC {v.airac}</span>}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {v.comment || '–'} · {v.updatedBy}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <button
                  type="button"
                  onClick={() => openApron(icao)}
                  className={cn(
                    'mt-1 w-full rounded-md px-2 py-1.5 text-left hover:bg-muted',
                    draft?.kind === 'apron' && draft.icao === icao && 'bg-muted ring-1 ring-border',
                  )}
                >
                  Apron frequencies
                  <span className="block truncate text-xs text-muted-foreground">
                    {list.apron[icao] ? `by stand · ${list.apron[icao]!.updatedBy}` : 'not set up'}
                  </span>
                </button>
                <p className="px-2 pt-1 text-xs text-muted-foreground" title="PDC text from the admin area, else TopSkyCPDLC.txt">
                  PDC: {list.dcl[icao] ?? 'TopSky file only'}
                </p>
              </section>
            ))}
        </nav>

        <main className="flex min-w-0 flex-1 flex-col gap-3 p-4">
          {panel === 'pdc' ? (
            <DclEditor onSaved={reload} />
          ) : panel === 'admins' ? (
            <AdminsPanel me={user.cid} />
          ) : panel === 'log' ? (
            <AuditLog />
          ) : !draft ? (
            <>
              {/* e.g. "Deleted." after removing a version */}
              {message && <p className={cn('text-sm', message.error ? 'text-red-300' : 'text-emerald-300')}>{message.text}</p>}
              <p className="text-muted-foreground">
                Pick a version on the left. To prepare a future AIRAC, open the active version and use “New version from this”. For a new
                airport use “Add airport”, then “New SID config” (or take over the live vSID config a plugin sends) and “Apron frequencies”.
              </p>
            </>
          ) : draft.kind === 'apron' ? (
            <>
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <span className="font-mono font-semibold">{draft.icao}</span>
                <span className="text-muted-foreground">apron frequencies by stand – applies right away when saved</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {'{ "rules": [ { "name": "Apron North", "frequency": "121.855", "stands": "A*,B1-B20,V107" } ] }'} – stands: names, prefix
                with *, or a range like B1-B20. The first matching rule wins. Stand names as in GRP's GRpluginStands.txt. Optional{' '}
                {'"color": "#ff8800"'} colours the frequency in the flight list.
              </p>
              <textarea
                className={cn(input, 'min-h-0 flex-1 resize-none font-mono text-xs leading-relaxed')}
                spellCheck={false}
                value={draft.text}
                onChange={(e) => setDraft({ ...draft, text: e.target.value })}
              />
              {message && (
                <pre
                  className={cn('max-h-40 overflow-auto text-sm whitespace-pre-wrap', message.error ? 'text-red-300' : 'text-emerald-300')}
                >
                  {message.text}
                </pre>
              )}
              <div className="flex gap-2">
                <Button variant="secondary" onClick={validate}>
                  Validate
                </Button>
                <Button onClick={save}>Save</Button>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <span className="font-mono font-semibold">{draft.icao}</span>
                <span className="text-muted-foreground">{draft.id ? `version ${draft.id}` : 'new version (not saved)'}</span>
                <label className="flex items-center gap-2">
                  WEF (UTC)
                  <input
                    className={cn(input, 'w-52 font-mono')}
                    value={draft.wef}
                    onChange={(e) => setDraft({ ...draft, wef: e.target.value })}
                  />
                </label>
                {list?.airac.next.map((a) => (
                  <Button key={a.ident} variant="outline" size="sm" onClick={() => setDraft({ ...draft, wef: `${a.date}T00:00:00.000Z` })}>
                    {a.ident} · {a.date}
                  </Button>
                ))}
              </div>
              <input
                className={input}
                placeholder="Comment (what changed)"
                value={draft.comment}
                onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
              />
              {draft.id && draft.id === activeId && (
                <p className="text-sm text-amber-300">This is the active version: saving changes it for everyone right away.</p>
              )}
              {!Number.isNaN(wefTime) && wefTime <= Date.now() && draft.id !== activeId && (
                <p className="text-sm text-amber-300">
                  WEF is in the past: this version applies as soon as it is saved, unless a later one exists.
                </p>
              )}
              <textarea
                className={cn(input, 'min-h-0 flex-1 resize-none font-mono text-xs leading-relaxed')}
                spellCheck={false}
                value={draft.text}
                onChange={(e) => setDraft({ ...draft, text: e.target.value })}
              />
              {message && (
                <pre
                  className={cn('max-h-40 overflow-auto text-sm whitespace-pre-wrap', message.error ? 'text-red-300' : 'text-emerald-300')}
                >
                  {message.text}
                </pre>
              )}
              <div className="flex gap-2">
                <Button variant="secondary" onClick={validate}>
                  Validate
                </Button>
                <Button onClick={save}>Save</Button>
                {draft.id && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setDraft({ ...draft, id: undefined, wef: `${list?.airac.next[0].date}T00:00:00.000Z`, comment: '' });
                      setMessage(undefined);
                    }}
                  >
                    New version from this
                  </Button>
                )}
                {draft.id && draft.id !== activeId && (
                  <Button variant="ghost" className="ml-auto text-red-300" onClick={remove}>
                    Delete version
                  </Button>
                )}
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
