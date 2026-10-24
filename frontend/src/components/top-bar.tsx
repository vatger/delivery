import type { ReactNode } from 'react';
import { CircleHelp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { type Row, STATUS_COLOR, STATUS_LABEL, type Status } from '@/lib/flight-status';
import type { StateMessage, UiRequest } from '@/lib/protocol';
import { cn } from '@/lib/utils';

interface Props {
  state?: StateMessage;
  connected: boolean;
  rows: Row[];
  onSettings(patch: Omit<Extract<UiRequest, { type: 'settings' }>, 'type'>): void;
  onHelp(): void;
}

const COUNTED: Status[] = ['nosid', 'todo', 'ready', 'cleared'];

export function TopBar({ state, connected, rows, onSettings, onHelp }: Props) {
  const s = state?.settings;
  return (
    <header className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b px-4 py-2.5">
      <div className="flex items-baseline gap-2">
        <h1 className="font-mono text-lg font-semibold tracking-wider">{state?.airport ?? '····'}</h1>
        <span className="text-sm text-muted-foreground">Delivery</span>
      </div>

      <div className="flex items-center gap-3 text-xs">
        <Link ok={connected} label="Backend" />
        <Link ok={!!state?.pluginConnected} label="EuroScope" />
        {state?.pluginConnected && state.readOnly && (
          <span
            title={`${state.readOnly}. Nothing is written to EuroScope; switch with .delivery readonly on/off`}
            className="rounded-md bg-sky-500/15 px-2 py-0.5 font-semibold tracking-wide text-sky-300 ring-1 ring-sky-500/40 ring-inset"
          >
            READ-ONLY
          </span>
        )}
      </div>

      <div className="flex items-center gap-4 font-mono text-sm">
        <Runways label="DEP" rwys={s?.depRwys} className="text-foreground" />
        <Runways label="ARR" rwys={s?.arrRwys} className="text-muted-foreground" />
      </div>

      <div className="flex items-center gap-2" aria-label="Counters">
        {COUNTED.map((st) => {
          const n = rows.filter((r) => r.status === st).length;
          return (
            <span
              key={st}
              className={cn('rounded-md px-2 py-0.5 text-xs font-medium tabular-nums ring-1 ring-inset', STATUS_COLOR[st].chip, n === 0 && 'opacity-40')}
            >
              {n} {STATUS_LABEL[st]}
            </span>
          );
        })}
      </div>

      <div className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <Toggle
          label="LVP"
          hint="L"
          checked={!!s?.lvp}
          onChange={(v) => onSettings({ lvp: v })}
          className="data-[state=checked]:bg-amber-400"
        />
        {state && (
          <span title="The best SID, runway and initial climb are written into EuroScope; SIDs picked by hand stay">
            <Toggle label="Auto SID" checked={state.autoSid} onChange={(v) => onSettings({ autoSid: v })} />
          </span>
        )}
        {state && (
          <span className="flex items-center gap-1.5" title="New flights get a code from CCAMS or TopSky in EuroScope">
            <Toggle label="Auto squawk" checked={state.squawk.auto} onChange={(v) => onSettings({ autoSquawk: v })} />
            <span className={cn('text-xs', state.squawk.providers.length ? 'text-muted-foreground' : 'text-amber-300')}>
              {state.squawk.providers.length ? state.squawk.providers.map((p) => (p === 'ccams' ? 'CCAMS' : 'TopSky')).join(' / ') : 'no CCAMS/TopSky'}
            </span>
          </span>
        )}
        {state && Object.keys(state.toggles.areas).length > 0 && (
          <Group label="Areas">
            {Object.entries(state.toggles.areas).map(([name, on]) => (
              <Toggle key={name} label={name} checked={on} onChange={(v) => onSettings({ areas: { [name]: v } })} />
            ))}
          </Group>
        )}
        {state && Object.keys(state.toggles.customRules).length > 0 && (
          <Group label="Rules">
            {Object.entries(state.toggles.customRules).map(([name, on]) => (
              <Toggle key={name} label={name} checked={on} onChange={(v) => onSettings({ customRules: { [name]: v } })} />
            ))}
          </Group>
        )}
        <Button variant="ghost" size="sm" onClick={onHelp} className="gap-2">
          <CircleHelp className="size-4" /> Help <Kbd>?</Kbd>
        </Button>
      </div>
    </header>
  );
}

function Link({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={cn('flex items-center gap-1.5', ok ? 'text-muted-foreground' : 'font-medium text-red-300')}>
      <span className={cn('size-2 rounded-full', ok ? 'bg-emerald-500' : 'animate-pulse bg-red-500')} />
      {label}
      {!ok && ' disconnected'}
    </span>
  );
}

function Runways({ label, rwys, className }: { label: string; rwys?: string[]; className?: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="font-sans text-xs text-muted-foreground">{label}</span>
      <span className={className}>{rwys?.length ? rwys.join(' ') : '–'}</span>
    </span>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
  className,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange(v: boolean): void;
  className?: string;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-1.5">
      <Switch checked={checked} onCheckedChange={onChange} className={className} />
      <span className={cn(checked ? 'text-foreground' : 'text-muted-foreground')}>{label}</span>
      {hint && <Kbd>{hint}</Kbd>}
    </label>
  );
}
