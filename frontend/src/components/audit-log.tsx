import { Download } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/auth';
import { cn } from '@/lib/utils';

/** Mirrors backend/src/audit/audit-log.service.ts AuditEntry. */
interface Entry {
  t: string;
  airport?: string;
  kind: 'ui' | 'cmd' | 'dcl' | 'link' | 'admin';
  by: string;
  name?: string;
  callsign?: string;
  action: string;
  value?: string;
  ok?: boolean;
  error?: string;
}

const KINDS: { kind: Entry['kind']; label: string }[] = [
  { kind: 'ui', label: 'UI action' },
  { kind: 'cmd', label: 'ES command' },
  { kind: 'dcl', label: 'pilot datalink' },
  { kind: 'link', label: 'connection' },
  { kind: 'admin', label: 'admin' },
];
/** shortcut: only the newest rows are drawn; a virtualised list if a day ever needs scrolling through all of them */
const MAX_ROWS = 500;

const input = 'rounded-md border bg-transparent px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-ring';
const today = () => new Date().toISOString().slice(0, 10);

/** Audit log of one UTC day, newest first; today's follows live. */
export function AuditLog() {
  const [days, setDays] = useState<{ day: string; bytes: number }[]>([]);
  const [day, setDay] = useState(today());
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState<string>();
  const [filter, setFilter] = useState({ airport: '', callsign: '', by: '', kind: '' });

  useEffect(() => {
    api<{ days: { day: string; bytes: number }[] }>('/api/admin/log')
      .then((r) => setDays(r.days))
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    let loaded: Entry[] | undefined;
    const early: Entry[] = [];
    // today: listen first, so nothing written while the day loads is missed
    const live = day === today() ? new EventSource('/api/admin/log/live') : undefined;
    if (live)
      live.onmessage = (m) => {
        const e = JSON.parse(m.data) as Entry;
        if (loaded) setEntries((list) => [...list, e]);
        else early.push(e);
      };
    setEntries([]);
    setError(undefined);
    api<{ entries: Entry[] }>(`/api/admin/log/${day}`)
      .then((r) => {
        const last = r.entries.at(-1)?.t ?? '';
        loaded = [...r.entries, ...early.filter((e) => e.t > last)];
        setEntries(loaded);
      })
      .catch((e) => setError(e.message));
    return () => live?.close();
  }, [day]);

  const shown = useMemo(() => {
    const has = (v: string | undefined, f: string) => !f || (v ?? '').toUpperCase().includes(f.toUpperCase());
    const name = (e: Entry) => `${e.by} ${e.name ?? ''}`;
    const all = entries.filter(
      (e) =>
        has(e.airport, filter.airport) &&
        has(e.callsign, filter.callsign) &&
        has(name(e), filter.by) &&
        (!filter.kind || e.kind === filter.kind),
    );
    return { total: all.length, rows: all.slice(-MAX_ROWS).reverse() };
  }, [entries, filter]);

  const dayList = days.some((d) => d.day === today()) ? days : [{ day: today(), bytes: 0 }, ...days];
  const text = (key: keyof typeof filter, placeholder: string, width: string) => (
    <input
      className={cn(input, width)}
      placeholder={placeholder}
      aria-label={placeholder}
      value={filter[key]}
      onChange={(e) => setFilter({ ...filter, [key]: e.target.value })}
    />
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select className={cn(input, 'font-mono')} value={day} onChange={(e) => setDay(e.target.value)} aria-label="Day (UTC)">
          {dayList.map((d) => (
            <option key={d.day} value={d.day} className="bg-background">
              {d.day}
              {d.day === today() ? ' (live)' : ''}
            </option>
          ))}
        </select>
        {text('airport', 'Airport', 'w-20 font-mono uppercase')}
        {text('callsign', 'Callsign', 'w-28 font-mono uppercase')}
        {text('by', 'CID / name', 'w-32')}
        <select className={input} value={filter.kind} onChange={(e) => setFilter({ ...filter, kind: e.target.value })} aria-label="Kind">
          <option value="" className="bg-background">
            all kinds
          </option>
          {KINDS.map((k) => (
            <option key={k.kind} value={k.kind} className="bg-background">
              {k.label}
            </option>
          ))}
        </select>
        <span className="text-muted-foreground">
          {shown.total > MAX_ROWS ? `newest ${MAX_ROWS} of ${shown.total}` : shown.total} entries
        </span>
        <Button variant="outline" size="sm" className="ml-auto gap-2" asChild>
          <a href={`/api/admin/log/${day}/download`} download>
            <Download className="size-4" /> Download day
          </a>
        </Button>
      </div>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <div className="min-h-0 flex-1 overflow-auto rounded-md border">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-background text-left text-muted-foreground">
            <tr>
              {['Time (UTC)', 'Airport', 'Kind', 'By', 'Callsign', 'Action', 'Value', 'Result'].map((h) => (
                <th key={h} className="px-2 py-1.5 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="font-mono">
            {shown.rows.map((e, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: entries have no id and the rows hold no state
              <tr key={`${e.t}-${i}`} className="border-t align-top">
                <td className="px-2 py-1 whitespace-nowrap">{e.t.slice(11, 19)}</td>
                <td className="px-2 py-1">{e.airport}</td>
                <td className="px-2 py-1 font-sans text-muted-foreground">{KINDS.find((k) => k.kind === e.kind)?.label ?? e.kind}</td>
                <td className="px-2 py-1 whitespace-nowrap" title={e.name}>
                  {e.by}
                  {e.name && <span className="ml-1 font-sans text-muted-foreground">{e.name}</span>}
                </td>
                <td className="px-2 py-1">{e.callsign}</td>
                <td className="px-2 py-1">{e.action}</td>
                <td className="max-w-md px-2 py-1 break-all whitespace-pre-wrap">{e.value}</td>
                <td className={cn('px-2 py-1', e.ok === false && 'text-red-300')}>
                  {e.ok === undefined ? '' : e.ok ? 'ok' : (e.error ?? 'failed')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
