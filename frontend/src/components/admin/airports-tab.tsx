import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { coverage } from '@/lib/apron-coverage';
import { api } from '@/lib/auth';
import { cn } from '@/lib/utils';
import { Card, Chip, Confirm, DetailHead, dotTone, input, ListItem, MasterDetail, SaveBar, type Tone } from './parts';
import type { ListResponse } from './types';

/** What the editor shows: an existing version (id) or a new one not saved yet. */
interface Draft {
  /** sid: vSID airport config version; apron: apron frequencies by stand (one per airport, no WEF) */
  kind: 'sid' | 'apron';
  icao: string;
  id?: string;
  wef: string;
  comment: string;
  text: string;
  /** wef, comment and text as opened; a difference means unsaved changes */
  orig: string;
}

interface Rule {
  name: string;
  frequency: string;
  stands: string;
  color?: string;
  /** "25C,25L": only while one of these is an active DEP runway */
  actDepRwy?: string;
  /** "121.955,119.900": who takes over while the frequency is not staffed */
  fallback?: string;
}

const TEMPLATE = { elevation: 0, runways: '', transAlt: 5000, maxInitialClimb: 5000, sids: {} };
const fmt = (iso: string) => `${iso.replace('T', ' ').slice(0, 16)}z`;
const snap = (d: { wef: string; comment: string; text: string }) => JSON.stringify([d.wef, d.comment, d.text]);
const RULE_COLORS = ['#38bdf8', '#fbbf24', '#6ee7b7', '#f472b6', '#a78bfa'];
/** name, frequency, stands, colour, delete; runways and fallback go in a second line */
const RULE_GRID = 'grid grid-cols-[1.2fr_110px_1.6fr_56px_32px] gap-2';

type Sub = 'sid' | 'apron' | 'pdc';
type Row = ListResponse['airports'][string];

/** Airports: SID config versions, apron frequencies and the PDC text per airport, in a list + detail layout. */
export function AirportsTab({ list, reload, goPdc }: { list: ListResponse | undefined; reload(): void; goPdc(): void }) {
  const [icao, setIcao] = useState<string>();
  const [sub, setSub] = useState<Sub>('sid');
  const [draft, setDraft] = useState<Draft>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [added, setAdded] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [newIcao, setNewIcao] = useState('');
  const [search, setSearch] = useState('');
  const [attention, setAttention] = useState(false);
  const [asJson, setAsJson] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [stands, setStands] = useState<{ stands: string[]; problem: string | null }>();

  const rows = useMemo<[string, Row][]>(
    () =>
      list
        ? [
            ...Object.entries(list.airports),
            ...added.filter((i) => !list.airports[i]).map((i) => [i, { activeId: null, versions: [], live: null }] as [string, Row]),
          ].sort(([a], [b]) => a.localeCompare(b))
        : [],
    [list, added],
  );

  const status = (i: string, a: Row): Record<Sub, { tone: Tone; text: string }> => {
    const next = a.versions.find((v) => Date.parse(v.wef) > Date.now());
    const active = a.versions.find((v) => v.id === a.activeId);
    const rules = list?.apron[i]?.config.rules.length;
    return {
      sid: a.live
        ? { tone: 'info', text: `live vSID${next ? ` · next ${next.airac}` : ''}` }
        : active
          ? { tone: 'ok', text: `server ${active.airac}${next ? ` · next ${next.airac}` : ''}` }
          : { tone: 'warn', text: 'none' },
      apron: rules ? { tone: 'ok', text: `${rules} rule${rules > 1 ? 's' : ''}` } : { tone: 'warn', text: 'none' },
      pdc: list?.dcl[i] ? { tone: 'ok', text: list.dcl[i]! } : { tone: 'warn', text: 'none' },
    };
  };
  const needsAttention = (i: string, a: Row) => Object.values(status(i, a)).some((s) => s.tone === 'warn');

  const dirty = !!draft && (!draft.id && draft.kind === 'sid' ? true : snap(draft) !== draft.orig);
  const make = (d: Omit<Draft, 'orig'>, opened = true): Draft => ({ ...d, orig: opened ? snap(d) : '' });

  const select = (i: string, s: Sub = 'sid') => {
    if (draft && dirty && !confirm('Discard the unsaved changes?')) return;
    setIcao(i);
    setSub(s);
    setDraft(undefined);
    setMessage(undefined);
    setConfirmDelete(false);
    setAsJson(false);
    if (s === 'apron') openApron(i);
  };

  const open = (i: string, id: string) => {
    if (draft && dirty && !confirm('Discard the unsaved changes?')) return;
    api<{ wef: string; comment: string; config: unknown }>(`/api/admin/configs/${i}/${id}`)
      .then((v) => {
        setDraft(make({ kind: 'sid', icao: i, id, wef: v.wef, comment: v.comment, text: JSON.stringify(v.config, null, 2) }));
        setMessage(undefined);
        setConfirmDelete(false);
      })
      .catch((e) => setMessage({ text: e.message, error: true }));
  };

  const openApron = (i: string) => {
    api<{ config: unknown }>(`/api/admin/configs/apron/${i}`)
      .then((v) => {
        setDraft(make({ kind: 'apron', icao: i, wef: '', comment: '', text: JSON.stringify(v.config, null, 2) }));
        setMessage(undefined);
      })
      .catch((e) => setMessage({ text: e.message, error: true }));
    setStands(undefined);
    api<{ stands: string[]; problem: string | null }>(`/api/admin/stands/${i}`)
      .then(setStands)
      .catch(() => setStands({ stands: [], problem: 'stands unavailable' }));
  };

  /** WEF for a new version: now for an airport without versions (it applies right away), else the next AIRAC. */
  const newWef = (i: string) =>
    list?.airports[i]?.versions.length ? `${list.airac.next[0].date}T00:00:00.000Z` : new Date().toISOString();

  const newSid = (i: string) => {
    setDraft(make({ kind: 'sid', icao: i, wef: newWef(i), comment: 'new airport', text: JSON.stringify(TEMPLATE, null, 2) }, false));
    setMessage({ text: 'Template for a new airport. Paste a whole vSID file instead if you have one – the airport is taken out of it.' });
  };

  const takeLive = (i: string) =>
    api<{ source: string; config: unknown }>(`/api/admin/configs/live/${i}`)
      .then((v) => {
        setDraft(
          make({ kind: 'sid', icao: i, wef: newWef(i), comment: `from vSID ${v.source}`, text: JSON.stringify(v.config, null, 2) }, false),
        );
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
    if (config === undefined || !draft) return;
    if (draft.kind === 'apron') {
      try {
        await api(`/api/admin/configs/apron/${draft.icao}`, { method: 'POST', body: { config } });
        setDraft({ ...draft, orig: snap(draft) });
        setMessage({ text: 'Saved. Flight labels update right away.' });
        reload();
      } catch (e) {
        setMessage({ text: (e as Error).message, error: true });
      }
      return;
    }
    if (Number.isNaN(Date.parse(draft.wef)))
      return setMessage({ text: 'WEF must be a UTC date and time like 2026-11-27T00:00:00Z.', error: true });
    try {
      const { id } = await api<{ id: string }>(`/api/admin/configs/${draft.icao}`, {
        method: 'POST',
        body: { wef: new Date(draft.wef).toISOString(), comment: draft.comment, config },
      });
      setDraft({ ...draft, id, orig: snap(draft) });
      setMessage({ text: `Saved as version ${id}.` });
      reload();
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    }
  };

  const discard = () => {
    if (!draft) return;
    if (draft.kind === 'apron') return openApron(draft.icao);
    if (draft.id) {
      const [wef, comment, text] = JSON.parse(draft.orig);
      setDraft({ ...draft, wef, comment, text });
    } else setDraft(undefined);
    setMessage(undefined);
  };

  const remove = async () => {
    if (!draft?.id) return;
    try {
      await api(`/api/admin/configs/${draft.icao}/${draft.id}`, { method: 'DELETE' });
      setDraft(undefined);
      setConfirmDelete(false);
      setMessage({ text: 'Deleted. A copy stays in the history.' });
      reload();
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    }
  };

  // --- apron rules as a form; the JSON text stays the one source of truth
  const rules: Rule[] | undefined = useMemo(() => {
    if (draft?.kind !== 'apron') return undefined;
    try {
      const r = JSON.parse(draft.text)?.rules;
      return Array.isArray(r) ? r : undefined;
    } catch {
      return undefined;
    }
  }, [draft]);
  const setRules = (next: Rule[]) => draft && setDraft({ ...draft, text: JSON.stringify({ rules: next }, null, 2) });
  const cover = useMemo(
    () =>
      rules && stands
        ? coverage(
            rules.map((r) => ({ stands: String(r.stands ?? '') })),
            stands.stands,
          )
        : [],
    [rules, stands],
  );

  const current = icao ? rows.find(([i]) => i === icao)?.[1] : undefined;
  const q = search.trim().toUpperCase();
  const shown = rows.filter(([i, a]) => (!q || i.includes(q)) && (!attention || needsAttention(i, a)));
  const missing = rows.filter(([i, a]) => needsAttention(i, a)).length;
  const activeId = draft && list?.airports[draft.icao]?.activeId;
  const wefTime = draft ? Date.parse(draft.wef) : NaN;
  const st = icao && current ? status(icao, current) : undefined;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  return (
    <MasterDetail
      side={
        <>
          <div className="flex flex-col gap-2 border-b p-3">
            <div className="flex items-center justify-between">
              <b>Airports</b>
              <Button variant="outline" size="sm" onClick={() => setAdding(!adding)}>
                <Plus className="size-4" /> Add airport
              </Button>
            </div>
            <input className={cn(input, 'w-full')} placeholder="Search ICAO" value={search} onChange={(e) => setSearch(e.target.value)} />
            <div className="flex gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setAttention(false)}
                className={cn('rounded-full border px-2', !attention && 'bg-muted')}
              >
                All {rows.length}
              </button>
              <button
                type="button"
                onClick={() => setAttention(true)}
                className={cn('rounded-full border border-amber-300/30 px-2 text-amber-300', attention && 'bg-muted')}
              >
                Needs attention {missing}
              </button>
            </div>
          </div>
          {adding && (
            <form
              className="m-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const i = newIcao.trim().toUpperCase();
                if (!/^[A-Z]{4}$/.test(i)) return setMessage({ text: 'ICAO must be four letters.', error: true });
                if (!list?.airports[i] && !added.includes(i)) setAdded([...added, i]);
                setNewIcao('');
                setAdding(false);
                select(i, 'sid');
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
                Add
              </Button>
            </form>
          )}
          <div className="min-h-0 flex-1 overflow-auto p-2">
            {shown.map(([i, a]) => {
              const s = status(i, a);
              return (
                <ListItem
                  key={i}
                  active={i === icao}
                  dirty={i === icao && dirty}
                  title={<span className="font-mono">{i}</span>}
                  right={
                    <span className="inline-flex gap-1" title="SID · Apron · PDC">
                      {([s.sid, s.apron, s.pdc] as const).map((c, n) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: three fixed dots
                        <span key={n} className={cn('size-2 rounded-full', dotTone[c.tone])} />
                      ))}
                    </span>
                  }
                  sub={`${a.live ? 'live vSID · ' : ''}${a.versions.length} version${a.versions.length === 1 ? '' : 's'} · ${list?.apron[i]?.config.rules.length ?? 0} apron rules`}
                  onClick={() => select(i)}
                />
              );
            })}
            {list && shown.length === 0 && <p className="p-2 text-sm text-muted-foreground">No airport matches.</p>}
          </div>
        </>
      }
    >
      {!icao || !current || !st ? (
        <p className="p-6 text-muted-foreground">
          Pick an airport on the left, or add one. The dots show SID, apron and PDC text: amber means something is missing.
          {message && <span className={cn('mt-2 block text-sm', message.error ? 'text-red-300' : 'text-emerald-300')}>{message.text}</span>}
        </p>
      ) : (
        <>
          <DetailHead
            title={<span className="font-mono">{icao}</span>}
            right={
              list && (
                <span className="text-xs text-muted-foreground">
                  current AIRAC {list.airac.current.ident} since {list.airac.current.date}
                </span>
              )
            }
          >
            <Chip tone={st.sid.tone}>SID: {st.sid.text}</Chip>
            <Chip tone={st.apron.tone}>Apron: {st.apron.text}</Chip>
            <Chip tone={st.pdc.tone}>PDC: {st.pdc.text}</Chip>
          </DetailHead>
          <nav className="flex gap-1 border-b px-5">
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
                onClick={() => select(icao, key)}
                className={cn(
                  '-mb-px border-b-2 px-3 py-2 text-sm',
                  sub === key ? 'border-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {title}
              </button>
            ))}
          </nav>

          {confirmDelete && draft?.id && (
            <Confirm
              text={
                <>
                  Delete version <b className="font-mono">{draft.id}</b> of {draft.icao}? A copy stays in the history.
                </>
              }
              action="Delete version"
              onYes={remove}
              onNo={() => setConfirmDelete(false)}
            />
          )}

          <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
            {sub === 'pdc' ? (
              <Card title="PDC text" hint="Texts and their airports are edited under PDC texts.">
                {list?.dcl[icao] ? (
                  <div className="flex items-center gap-2 text-sm">
                    <Chip tone="ok">{list.dcl[icao]}</Chip>
                    <span className="text-muted-foreground">is used for {icao}.</span>
                    <Button variant="outline" size="sm" onClick={goPdc}>
                      Open PDC texts
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-2 text-sm">
                    <p>
                      <span className="text-amber-300">No PDC text for {icao}.</span> It uses the DCL line of the first controller's
                      TopSkyCPDLC.txt, or DCL cannot be switched on.
                    </p>
                    <Button variant="outline" size="sm" onClick={goPdc}>
                      Add {icao} to a text
                    </Button>
                  </div>
                )}
              </Card>
            ) : sub === 'apron' ? (
              !draft || draft.kind !== 'apron' ? (
                <p className={cn('text-sm', message?.error ? 'text-red-300' : 'text-muted-foreground')}>{message?.text ?? 'Loading…'}</p>
              ) : (
                <div className="grid grid-cols-[minmax(0,1fr)_340px] gap-4">
                  <Card
                    title="Apron rules"
                    hint="First matching rule wins. Stands: names, prefix with *, or a range like B1-B20. Applies right away when saved."
                    action={
                      <div className="inline-flex overflow-hidden rounded-md border text-xs">
                        {(['Form', 'JSON'] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            disabled={m === 'Form' && !rules}
                            onClick={() => setAsJson(m === 'JSON')}
                            className={cn(
                              'px-3 py-1 disabled:opacity-40',
                              (m === 'JSON') === (asJson || !rules) ? 'bg-muted' : 'text-muted-foreground',
                            )}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    }
                  >
                    {rules && !asJson ? (
                      <>
                        {rules.length === 0 ? (
                          <p className="mb-2 text-sm text-muted-foreground">
                            No rules yet. Without a rule the flight list shows no apron frequency.
                          </p>
                        ) : (
                          <div className={cn(RULE_GRID, 'mb-1 text-xs text-muted-foreground')}>
                            <span>Name</span>
                            <span>Frequency</span>
                            <span>Stands</span>
                            <span>Colour</span>
                            <span />
                          </div>
                        )}
                        {rules.map((r, n) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: rules are told apart by their position
                          <div key={n} className="mb-3">
                            <div className={cn(RULE_GRID, 'items-center')}>
                              <input
                                className={input}
                                value={r.name ?? ''}
                                aria-label="Rule name"
                                onChange={(e) => setRules(rules.map((x, j) => (j === n ? { ...x, name: e.target.value } : x)))}
                              />
                              <input
                                className={cn(input, 'font-mono')}
                                value={r.frequency ?? ''}
                                aria-label="Frequency"
                                onChange={(e) => setRules(rules.map((x, j) => (j === n ? { ...x, frequency: e.target.value } : x)))}
                              />
                              <input
                                className={cn(input, 'font-mono')}
                                value={r.stands ?? ''}
                                aria-label="Stands"
                                onChange={(e) => setRules(rules.map((x, j) => (j === n ? { ...x, stands: e.target.value } : x)))}
                              />
                              <input
                                type="color"
                                className="h-8 w-full rounded-md border bg-transparent p-0"
                                value={r.color ?? RULE_COLORS[n % RULE_COLORS.length]}
                                aria-label="Colour"
                                onChange={(e) => setRules(rules.map((x, j) => (j === n ? { ...x, color: e.target.value } : x)))}
                              />
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                className="text-red-300"
                                aria-label="Delete rule"
                                onClick={() => setRules(rules.filter((_, j) => j !== n))}
                              >
                                <Trash2 className="size-4" />
                              </Button>
                            </div>
                            <div className="mt-1 grid grid-cols-2 gap-2 pr-10">
                              {(
                                [
                                  ['actDepRwy', 'Runways', 'always', 'Only while one of these is an active DEP runway, e.g. 25C,25L'],
                                  [
                                    'fallback',
                                    'Fallback',
                                    'first rule',
                                    'Takes over while the frequency is not staffed, e.g. 121.955,119.900; first staffed wins',
                                  ],
                                ] as const
                              ).map(([key, label, empty, hint]) => (
                                <label key={key} className="flex items-center gap-2 text-xs text-muted-foreground" title={hint}>
                                  {label}
                                  <input
                                    className={cn(input, 'min-w-0 flex-1 font-mono')}
                                    value={r[key] ?? ''}
                                    placeholder={empty}
                                    // empty leaves the field out: the config has no empty values
                                    onChange={(e) =>
                                      setRules(rules.map((x, j) => (j === n ? { ...x, [key]: e.target.value || undefined } : x)))
                                    }
                                  />
                                </label>
                              ))}
                            </div>
                          </div>
                        ))}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            setRules([
                              ...rules,
                              { name: '', frequency: '', stands: '', color: RULE_COLORS[rules.length % RULE_COLORS.length] },
                            ])
                          }
                        >
                          <Plus className="size-4" /> Add rule
                        </Button>
                      </>
                    ) : (
                      <textarea
                        className={cn(input, 'min-h-64 w-full resize-y font-mono text-xs leading-relaxed')}
                        spellCheck={false}
                        value={draft.text}
                        onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                      />
                    )}
                    <div className="mt-3 flex gap-2">
                      <Button variant="secondary" size="sm" onClick={validate}>
                        Validate
                      </Button>
                    </div>
                  </Card>
                  <Card title="Stand coverage" hint={stands ? `${stands.stands.length} stands from GRpluginStands.txt` : 'Loading stands…'}>
                    {stands?.problem && stands.stands.length === 0 ? (
                      <p className="text-sm text-amber-300">
                        No stands: {stands.problem}. Open the flight list with the plugin connected for this airport.
                      </p>
                    ) : stands && rules ? (
                      <Coverage rules={rules} cover={cover} />
                    ) : (
                      <p className="text-sm text-muted-foreground">Fix the JSON to see the coverage.</p>
                    )}
                  </Card>
                </div>
              )
            ) : (
              <div className="grid grid-cols-[minmax(0,1fr)_300px] gap-4">
                <div>
                  <Card
                    title="Versions"
                    hint="Each applies from its WEF until the next one starts."
                    action={
                      <div className="flex gap-2">
                        {current.live && (
                          <Button variant="outline" size="sm" title={current.live.source} onClick={() => takeLive(icao)}>
                            Take over live vSID config
                          </Button>
                        )}
                        <Button variant="outline" size="sm" onClick={() => newSid(icao)}>
                          <Plus className="size-4" /> New version
                        </Button>
                      </div>
                    }
                  >
                    {current.versions.length === 0 && (
                      <p className="text-sm text-muted-foreground">
                        No SID config yet. Take over the live vSID config or start a new version.
                      </p>
                    )}
                    <ul>
                      {[...current.versions].reverse().map((v) => {
                        const future = Date.parse(v.wef) > Date.now();
                        const active = v.id === current.activeId;
                        return (
                          <li key={v.id}>
                            <button
                              type="button"
                              onClick={() => open(icao, v.id)}
                              className={cn(
                                'grid w-full grid-cols-[14px_1fr_auto] items-center gap-2.5 rounded-lg border border-transparent px-2.5 py-2 text-left hover:bg-muted',
                                draft?.id === v.id && 'border-border bg-muted',
                              )}
                            >
                              <i
                                className={cn(
                                  'block size-2.5 rounded-full border-2',
                                  active ? 'border-emerald-300 bg-emerald-300' : future ? 'border-sky-300' : 'border-muted-foreground',
                                )}
                              />
                              <span>
                                <span className="font-mono">{fmt(v.wef)}</span>
                                <span className="ml-2 text-xs text-muted-foreground">
                                  {v.comment || '–'} · {v.updatedBy}
                                </span>
                              </span>
                              {active ? (
                                <Chip tone="ok">active</Chip>
                              ) : future ? (
                                <Chip tone="info">AIRAC {v.airac}</Chip>
                              ) : (
                                <span className="text-xs text-muted-foreground">past</span>
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </Card>

                  {draft?.kind === 'sid' && (
                    <Card
                      title={draft.id ? `Edit version ${draft.id}` : 'New version (not saved)'}
                      hint="Config in vSID format; a whole vSID file can be pasted."
                    >
                      <div className="flex flex-wrap gap-3">
                        <label className="flex w-60 flex-col gap-1 text-xs text-muted-foreground">
                          WEF (UTC)
                          <input
                            className={cn(input, 'font-mono text-foreground')}
                            value={draft.wef}
                            onChange={(e) => setDraft({ ...draft, wef: e.target.value })}
                          />
                        </label>
                        <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-muted-foreground">
                          Comment
                          <input
                            className={cn(input, 'text-foreground')}
                            placeholder="what changed"
                            value={draft.comment}
                            onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
                          />
                        </label>
                      </div>
                      <div className="my-2 flex flex-wrap gap-1.5">
                        {list?.airac.next.map((a) => (
                          <Button
                            key={a.ident}
                            variant="outline"
                            size="xs"
                            onClick={() => setDraft({ ...draft, wef: `${a.date}T00:00:00.000Z` })}
                          >
                            {a.ident} · {a.date}
                          </Button>
                        ))}
                      </div>
                      {draft.id && draft.id === activeId && (
                        <p className="mb-2 text-sm text-amber-300">
                          This is the active version: saving changes it for everyone right away.
                        </p>
                      )}
                      {!Number.isNaN(wefTime) && wefTime <= Date.now() && draft.id !== activeId && (
                        <p className="mb-2 text-sm text-amber-300">
                          WEF is in the past: this version applies as soon as it is saved, unless a later one exists.
                        </p>
                      )}
                      <textarea
                        className={cn(input, 'min-h-72 w-full resize-y font-mono text-xs leading-relaxed')}
                        spellCheck={false}
                        value={draft.text}
                        onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                      />
                      <div className="mt-3 flex gap-2">
                        <Button variant="secondary" size="sm" onClick={validate}>
                          Validate
                        </Button>
                        {draft.id && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setDraft(
                                make({ ...draft, id: undefined, wef: `${list?.airac.next[0].date}T00:00:00.000Z`, comment: '' }, false),
                              );
                              setMessage(undefined);
                            }}
                          >
                            New version from this
                          </Button>
                        )}
                        {draft.id && draft.id !== activeId && (
                          <Button variant="ghost" size="sm" className="ml-auto text-red-300" onClick={() => setConfirmDelete(true)}>
                            Delete version
                          </Button>
                        )}
                      </div>
                    </Card>
                  )}
                </div>
                <div>
                  <Card title="What applies now" hint="Resolved from the WEFs.">
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                      <dt className="text-muted-foreground">source</dt>
                      <dd>
                        {current.live
                          ? 'live vSID (plugin)'
                          : current.activeId
                            ? `server ${current.versions.find((v) => v.id === current.activeId)?.airac}`
                            : 'none'}
                      </dd>
                      <dt className="text-muted-foreground">next</dt>
                      <dd>
                        {(() => {
                          const n = current.versions.find((v) => Date.parse(v.wef) > Date.now());
                          return n ? `${n.airac} on ${n.wef.slice(0, 10)}` : 'nothing planned';
                        })()}
                      </dd>
                    </dl>
                  </Card>
                  <Card title="AIRAC cycles ahead">
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                      {list?.airac.next.map((a) => (
                        <div key={a.ident} className="contents">
                          <dt className="font-mono text-muted-foreground">{a.ident}</dt>
                          <dd>
                            {a.date}
                            {current.versions.some((v) => v.airac === a.ident && Date.parse(v.wef) > Date.now()) && ' · version prepared'}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </Card>
                </div>
              </div>
            )}
            {message && sub !== 'pdc' && (
              <pre
                className={cn(
                  'mt-2 max-h-40 overflow-auto text-sm whitespace-pre-wrap',
                  message.error ? 'text-red-300' : 'text-emerald-300',
                )}
              >
                {message.text}
              </pre>
            )}
          </div>

          <SaveBar
            status={
              dirty ? (
                <span className="text-amber-300">Unsaved changes{draft?.kind === 'sid' && ' – a version applies from its WEF'}</span>
              ) : (
                <span className="text-muted-foreground">
                  {sub === 'pdc' ? 'PDC texts are saved under PDC texts.' : 'All changes saved.'}
                </span>
              )
            }
            canSave={dirty && sub !== 'pdc'}
            canDiscard={dirty}
            onSave={save}
            onDiscard={discard}
          />
        </>
      )}
    </MasterDetail>
  );
}

/** Which rule covers how many stands, and the stands without a rule. */
function Coverage({ rules, cover }: { rules: Rule[]; cover: { stand: string; rule: number }[] }) {
  const without = cover.filter((c) => c.rule < 0).length;
  const color = (n: number) => rules[n]?.color ?? RULE_COLORS[n % RULE_COLORS.length];
  return (
    <div className="space-y-2 text-xs">
      <div className="flex h-2.5 overflow-hidden rounded-full bg-muted">
        {rules.map((_, n) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: rules are told apart by their position
            key={n}
            style={{ width: `${(cover.filter((c) => c.rule === n).length / Math.max(cover.length, 1)) * 100}%`, background: color(n) }}
          />
        ))}
      </div>
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5">
        {rules.map((r, n) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rules are told apart by their position
          <div key={n} className="contents">
            <dt style={{ color: color(n) }}>{r.name || `rule ${n + 1}`}</dt>
            <dd>{cover.filter((c) => c.rule === n).length} stands</dd>
          </div>
        ))}
        <dt className={cn(without > 0 && 'text-amber-300')}>without rule</dt>
        <dd className={cn(without > 0 && 'text-amber-300')}>{without} stands</dd>
      </dl>
      <div className="flex max-h-48 flex-wrap gap-1 overflow-auto">
        {cover.map((c) => (
          <span
            key={c.stand}
            className={cn('rounded border px-1 font-mono text-[11px]', c.rule < 0 ? 'text-muted-foreground' : 'text-foreground')}
            style={c.rule >= 0 ? { borderColor: `${color(c.rule)}88` } : undefined}
          >
            {c.stand}
          </span>
        ))}
      </div>
    </div>
  );
}
