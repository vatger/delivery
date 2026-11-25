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
  apron: Record<string, { config: { rules: unknown[] }; updatedBy: string; updatedAt: string } | null>;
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

/** Status pill: ok, info, warn or none. */
function Chip({ c: [kind, text] }: { c: [string, string] }) {
  return (
    <span
      className={cn(
        'mr-1 inline-block rounded-full border px-2 text-xs whitespace-nowrap',
        kind === 'ok' && 'border-emerald-300/30 text-emerald-300',
        kind === 'info' && 'border-sky-300/30 text-sky-300',
        kind === 'warn' && 'border-amber-300/30 text-amber-300',
        kind === 'none' && 'text-muted-foreground',
      )}
    >
      {text}
    </span>
  );
}

/** Airport config versions: view, edit, validate, and prepare versions for a future AIRAC with their WEF. */
export function AdminPage({ user }: { user: User }) {
  const [list, setList] = useState<ListResponse>();
  const [draft, setDraft] = useState<Draft>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [loadError, setLoadError] = useState<string>();
  /** airports added here that have nothing stored yet */
  const [added, setAdded] = useState<string[]>([]);
  const [newIcao, setNewIcao] = useState('');
  const [tab, setTab] = useState<'airports' | 'pdc' | 'admins' | 'log'>('airports');
  /** airport whose detail view is open, and which part of it */
  const [icao, setIcao] = useState<string>();
  const [sub, setSub] = useState<'sid' | 'apron' | 'pdc'>('sid');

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

  const rows = list
    ? [
        ...Object.entries(list.airports),
        ...added.filter((i) => !list.airports[i]).map((i) => [i, { activeId: null, versions: [], live: null }] as const),
      ]
    : [];
  const current = icao ? rows.find(([i]) => i === icao)?.[1] : undefined;

  const sidChip = (a: NonNullable<typeof current>): [string, string] => {
    const next = a.versions.find((v) => Date.parse(v.wef) > Date.now());
    if (a.live) return ['info', `live vSID${next ? ` · next ${next.airac}` : ''}`];
    if (a.activeId)
      return ['ok', `server ${a.versions.find((v) => v.id === a.activeId)?.airac ?? ''}${next ? ` · next ${next.airac}` : ''}`];
    return ['warn', 'none'];
  };
  const apronChip = (i: string): [string, string] => {
    const n = list?.apron[i]?.config.rules.length;
    return n ? ['ok', `${n} rule${n > 1 ? 's' : ''}`] : ['warn', 'none'];
  };
  const pdcChip = (i: string): [string, string] => (list?.dcl[i] ? ['ok', list.dcl[i]!] : ['none', 'TopSky file only']);
  const show = (i: string, s: 'sid' | 'apron' | 'pdc') => {
    setIcao(i);
    setSub(s);
    setMessage(undefined);
    if (s === 'apron') openApron(i);
    else setDraft(undefined);
  };
  const tabs = [
    ['airports', 'Airports'],
    ['pdc', 'PDC texts'],
    ['admins', 'Admins'],
    ['log', 'Log'],
  ] as const;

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
        {tabs.map(([key, title]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setTab(key);
              if (key === 'airports') setIcao(undefined);
              setDraft(undefined);
            }}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm',
              tab === key ? 'border-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {title}
            {key === 'airports' && <span className="ml-1.5 text-xs text-muted-foreground">{rows.length}</span>}
          </button>
        ))}
      </nav>

      <main className="flex min-w-0 flex-1 flex-col gap-3 overflow-auto p-4">
        {tab === 'pdc' ? (
          <DclEditor onSaved={reload} />
        ) : tab === 'admins' ? (
          <AdminsPanel me={user.cid} />
        ) : tab === 'log' ? (
          <AuditLog />
        ) : !icao || !current ? (
          <>
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const i = newIcao.trim().toUpperCase();
                if (!/^[A-Z]{4}$/.test(i)) return setMessage({ text: 'ICAO must be four letters.', error: true });
                if (!list?.airports[i] && !added.includes(i)) setAdded([...added, i]);
                setNewIcao('');
                show(i, 'sid');
              }}
            >
              <h2 className="flex-1 text-base font-semibold">Airports</h2>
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
            {message && <p className={cn('text-sm', message.error ? 'text-red-300' : 'text-emerald-300')}>{message.text}</p>}
            <table className="w-full rounded-lg border text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="p-2">ICAO</th>
                  <th className="p-2">SID config</th>
                  <th className="p-2">Apron</th>
                  <th className="p-2">PDC text</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([i, a]) => (
                  <tr key={i} className="cursor-pointer border-t hover:bg-muted" onClick={() => show(i, 'sid')}>
                    <td className="p-2 font-mono font-semibold">{i}</td>
                    <td className="p-2">
                      <Chip c={sidChip(a)} />
                    </td>
                    <td className="p-2">
                      <Chip c={apronChip(i)} />
                    </td>
                    <td className="p-2">
                      <Chip c={pdcChip(i)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-muted-foreground">
              Green: configured. Blue: live vSID config from a connected plugin. Amber: missing. Click an airport to edit.
            </p>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setIcao(undefined);
                  setDraft(undefined);
                }}
              >
                <ArrowLeft className="size-4" /> Airports
              </Button>
              <h2 className="font-mono text-base font-semibold">{icao}</h2>
              <span>
                <Chip c={sidChip(current)} />
                <Chip c={apronChip(icao)} />
                <Chip c={pdcChip(icao)} />
              </span>
            </div>
            <div className="flex gap-1.5">
              {(
                [
                  ['sid', 'SID versions'],
                  ['apron', 'Apron'],
                  ['pdc', 'PDC'],
                ] as const
              ).map(([key, title]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => show(icao, key)}
                  className={cn('rounded-md border px-3 py-1 text-sm', sub === key ? 'bg-muted' : 'text-muted-foreground hover:bg-muted')}
                >
                  {title}
                </button>
              ))}
            </div>
            {sub === 'pdc' ? (
              <p className="text-sm text-muted-foreground">
                PDC text: <span className="text-foreground">{list?.dcl[icao] ?? 'none, TopSkyCPDLC.txt is used'}</span>. Texts and their
                airports are edited under{' '}
                <button type="button" className="underline" onClick={() => setTab('pdc')}>
                  PDC texts
                </button>
                .
              </p>
            ) : sub === 'apron' ? (
              draft?.kind === 'apron' ? (
                <>
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="font-mono font-semibold">{draft.icao}</span>
                    <span className="text-muted-foreground">apron frequencies by stand – applies right away when saved</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {'{ "rules": [ { "name": "Apron North", "frequency": "121.855", "stands": "A*,B1-B20,V107" } ] }'} – stands: names,
                    prefix with *, or a range like B1-B20. The first matching rule wins. Stand names as in GRP's GRpluginStands.txt.
                    Optional {'"color": "#ff8800"'} colours the frequency in the flight list.
                  </p>
                  <textarea
                    className={cn(input, 'min-h-0 flex-1 resize-none font-mono text-xs leading-relaxed')}
                    spellCheck={false}
                    value={draft.text}
                    onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                  />
                  {message && (
                    <pre
                      className={cn(
                        'max-h-40 overflow-auto text-sm whitespace-pre-wrap',
                        message.error ? 'text-red-300' : 'text-emerald-300',
                      )}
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
                message && <p className="text-sm text-red-300">{message.text}</p>
              )
            ) : draft?.kind === 'sid' ? (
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
                    <Button
                      key={a.ident}
                      variant="outline"
                      size="sm"
                      onClick={() => setDraft({ ...draft, wef: `${a.date}T00:00:00.000Z` })}
                    >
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
                    className={cn(
                      'max-h-40 overflow-auto text-sm whitespace-pre-wrap',
                      message.error ? 'text-red-300' : 'text-emerald-300',
                    )}
                  >
                    {message.text}
                  </pre>
                )}
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={validate}>
                    Validate
                  </Button>
                  <Button onClick={save}>Save</Button>
                  <Button variant="outline" onClick={() => setDraft(undefined)}>
                    Close
                  </Button>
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
            ) : (
              <>
                {message && <p className={cn('text-sm', message.error ? 'text-red-300' : 'text-emerald-300')}>{message.text}</p>}
                <div className="flex items-center gap-2">
                  <span className="flex-1 text-sm text-muted-foreground">Versions apply from their WEF (AIRAC cycle).</span>
                  {current.live && (
                    <Button variant="outline" size="sm" onClick={() => takeLive(icao)} title={current.live.source}>
                      Take over live vSID config
                    </Button>
                  )}
                  <Button variant="outline" size="sm" onClick={() => newSid(icao)}>
                    New version
                  </Button>
                </div>
                {current.versions.length === 0 && <p className="text-sm text-muted-foreground">No SID config yet.</p>}
                <ul className="space-y-2">
                  {[...current.versions].reverse().map((v) => {
                    const future = Date.parse(v.wef) > Date.now();
                    const active = v.id === current.activeId;
                    return (
                      <li key={v.id}>
                        <button
                          type="button"
                          onClick={() => open(icao, v.id)}
                          className={cn(
                            'w-full rounded-lg border px-3 py-2 text-left hover:bg-muted',
                            !future && !active && 'text-muted-foreground',
                          )}
                        >
                          <span className="flex items-center gap-2">
                            <span className="font-mono">{fmt(v.wef)}</span>
                            {active && <Chip c={['ok', 'active']} />}
                            {future && <Chip c={['info', `AIRAC ${v.airac}`]} />}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {v.comment || '–'} · {v.updatedBy}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
