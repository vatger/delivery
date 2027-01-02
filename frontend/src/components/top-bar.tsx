import { CircleHelp, KeyRound, LogOut, Plug, RadioTower, Settings, SlidersHorizontal, Volume2, VolumeX } from 'lucide-react';
import { Popover } from 'radix-ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { logout, type User } from '@/lib/auth';
import { openDcl, type Row, runwayCounts } from '@/lib/flight-status';
import type { Atis, CmdResult, StateMessage, UiRequest } from '@/lib/protocol';
import { cn } from '@/lib/utils';
import { input } from './admin/parts';

interface Props {
  state?: StateMessage;
  connected: boolean;
  rows: Row[];
  now: Date;
  onShowFlight(callsign: string): void;
  user: User;
  dclSound: boolean;
  onDclSound(v: boolean): void;
  showCtot: boolean;
  onShowCtot(v: boolean): void;
  onSettings(patch: Omit<Extract<UiRequest, { type: 'settings' }>, 'type'>): void;
  onHelp(): void;
  onToken(): void;
  onPluginHelp(): void;
  onDatalink(req: Extract<UiRequest, { type: 'setDcl' | 'setHoppieLogon' }>): Promise<CmdResult>;
}

export function TopBar({
  state,
  connected,
  rows,
  now,
  onShowFlight,
  user,
  dclSound,
  onDclSound,
  showCtot,
  onShowCtot,
  onSettings,
  onHelp,
  onToken,
  onPluginHelp,
  onDatalink,
}: Props) {
  const s = state?.settings;
  const dcl = openDcl(rows);
  return (
    <header className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b px-4 py-2.5">
      <div className="flex items-baseline gap-2">
        <h1 className="font-mono text-lg font-semibold tracking-wider">{state?.airport ?? '····'}</h1>
        <span className="text-sm text-muted-foreground">Delivery</span>
        <UtcClock />
        <AtisCodes atis={state?.atis} />
      </div>

      {/* the list scrolls, this bar does not: a waiting DCL request is always in sight */}
      {dcl.length > 0 && (
        <button
          type="button"
          tabIndex={-1}
          onClick={() => onShowFlight(dcl[0].flight.callsign)}
          title={`Open DCL requests: ${dcl.map((r) => r.flight.callsign).join(', ')} – click to go to the oldest`}
          className="rounded-md bg-amber-400/20 px-2.5 py-1 font-mono text-sm font-semibold text-amber-200 ring-1 ring-amber-400/60 ring-inset hover:bg-amber-400/30 motion-safe:animate-pulse"
        >
          DCL {dcl.length} · {dcl[0].flight.callsign}{' '}
          {Math.max(0, Math.floor((now.getTime() - Date.parse(dcl[0].flight.dcl!.receivedAt)) / 60_000))} min
        </button>
      )}

      <div className="flex items-center gap-3 text-xs">
        <Link ok={connected} label="Backend" />
        <Link ok={!!state?.pluginConnected} label="EuroScope" />
        {state?.controllers.map((c) => (
          <span
            key={c.cid}
            title={
              c.master ? 'Master: runs automation and DCL, writes to EuroScope for everyone' : 'Co-controller: writes go through the master'
            }
            className={cn('font-mono', c.master ? 'text-foreground' : 'text-muted-foreground')}
          >
            {c.callsign ?? c.cid}
            {c.master && ' ★'}
          </span>
        ))}
        {state?.plugin.version && state.plugin.version !== state.plugin.required && (
          <span
            title={`EuroScope runs plugin ${state.plugin.version}, this server needs ${state.plugin.required}. Nothing is written to EuroScope until it is updated.`}
            className="rounded-md bg-red-500/15 px-2 py-0.5 font-semibold tracking-wide text-red-300 ring-1 ring-red-500/40 ring-inset"
          >
            UPDATE PLUGIN {state.plugin.version} → {state.plugin.required}
          </span>
        )}
        {state?.pluginConnected && (
          <span
            title={
              state.cdmMaster.problem
                ? `${state.cdmMaster.problem}. CDM functions run only in the CDM master's EuroScope.`
                : `CDM master: CDM functions run in the EuroScope of ${state.cdmMaster.via}`
            }
            className={cn('font-mono', state.cdmMaster.problem ? 'font-medium text-amber-300' : 'text-muted-foreground')}
          >
            CDM {state.cdmMaster.via ?? (state.cdmMaster.stations?.length ? state.cdmMaster.stations.join(' ') : '—')}
          </span>
        )}
        {state?.pluginConnected && state.vsid.problem && (
          <span title={state.vsid.problem} className="font-mono font-medium text-amber-300">
            vSID {state.vsid.version ?? '?'} ⚠
          </span>
        )}
        {state?.pluginConnected && state.vfpc.problem && (
          <span title={`No VFPC check: ${state.vfpc.problem}`} className="font-mono font-medium text-amber-300">
            VFPC ⚠
          </span>
        )}
        {state?.pluginConnected && state.readOnly && (
          <span
            title={`${state.readOnly}. Nothing is written to EuroScope.`}
            className="rounded-md bg-sky-500/15 px-2 py-0.5 font-semibold tracking-wide text-sky-300 ring-1 ring-sky-500/40 ring-inset"
          >
            READ-ONLY
          </span>
        )}
        {state && (
          <span
            title={
              state.config.source === 'vsid'
                ? `SID rules from the vSID config in EuroScope: ${state.config.detail}`
                : `SID rules from the server config, version ${state.config.detail}${state.config.problem ? ` – ${state.config.problem}` : ''}`
            }
            className={cn(state.config.problem ? 'font-medium text-amber-300' : 'text-muted-foreground')}
          >
            CFG {state.config.source === 'vsid' ? 'vSID' : 'server'}
            {state.config.problem && ' !'}
          </span>
        )}
        {state?.pluginConnected && state.stands.problem && (
          <span title={`Apron labels need GRP stands: ${state.stands.problem}`} className="font-medium text-amber-300">
            Stands !
          </span>
        )}
        {state?.pluginConnected && state.datalink && state.dcl?.source === null && (
          // no PDC text: the plugin keeps DCL off and incoming requests go back to voice
          <span title={`DCL not available: ${state.dcl.problem ?? 'no PDC text'}`} className="text-muted-foreground">
            DCL off – no PDC text
          </span>
        )}
        {state?.pluginConnected && state.datalink && state.dcl?.source && (
          <DclSwitch datalink={state.datalink} source={state.dcl.source} disabled={!!state.readOnly} onDatalink={onDatalink} />
        )}
      </div>

      <div className="flex items-center gap-4 font-mono text-sm">
        <Runways label="DEP" rwys={s?.depRwys} className="text-foreground" />
        <Runways label="ARR" rwys={s?.arrRwys} className="text-muted-foreground" />
      </div>

      <div
        role="group"
        className="flex items-center gap-2"
        aria-label="Departures per runway"
        title="Flights from start-up up to and including line-up, per runway (also without clearance flag)"
      >
        {Object.entries(runwayCounts(rows, s?.depRwys)).map(([rwy, n]) => (
          <span
            key={rwy}
            className={cn(
              'rounded-md bg-muted px-2 py-0.5 font-mono text-xs font-medium tabular-nums ring-1 ring-border ring-inset',
              n === 0 && 'opacity-40',
            )}
          >
            {rwy} <span className="text-foreground">{n}</span>
          </span>
        ))}
      </div>

      <div className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <Toggle
          label="LVP"
          hint="L"
          checked={!!s?.lvp}
          onChange={(v) => onSettings({ lvp: v })}
          className="data-[state=checked]:bg-amber-400"
          disabled={!!state?.readOnly}
        />
        {state && !state.squawk.providers.length && (
          <span
            className="text-xs text-amber-300"
            title="New flights get their squawk from CCAMS or TopSky in EuroScope; neither is loaded"
          >
            no CCAMS/TopSky
          </span>
        )}
        <Button
          variant="ghost"
          size="icon"
          onClick={() => onDclSound(!dclSound)}
          aria-pressed={dclSound}
          aria-label="Request sound"
          title={`Request sound ${dclSound ? 'on' : 'off'}: chime on a new DCL request or silent start-up request from the VDGS (this browser only)`}
        >
          {dclSound ? <Volume2 className="size-4" /> : <VolumeX className="size-4 text-muted-foreground" />}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onShowCtot(!showCtot)}
          aria-pressed={showCtot}
          className={cn('font-mono text-xs', !showCtot && 'text-muted-foreground line-through')}
          title={`CTOT column ${showCtot ? 'shown' : 'hidden: a flight with a CTOT gets a hint in Notes'} (this browser only)`}
        >
          CTOT
        </Button>
        {state && <SidToggles toggles={state.toggles} onSettings={onSettings} disabled={!!state.readOnly} />}
        {state && <ApronToggles aprons={state.aprons} onSettings={onSettings} disabled={!!state.readOnly} />}
        <Button variant="ghost" size="sm" onClick={onHelp} className="gap-2">
          <CircleHelp className="size-4" /> Help <Kbd>?</Kbd>
        </Button>
        <Button variant="ghost" size="sm" onClick={onPluginHelp} className="gap-2" title="EuroScope plugin: setup and commands">
          <Plug className="size-4" /> Plugin
        </Button>
        <span className="flex items-center gap-1 border-l pl-4 text-xs text-muted-foreground">
          <span title={`CID ${user.cid}`}>{user.name}</span>
          <Button
            variant="ghost"
            size="icon"
            onClick={onToken}
            title={
              user.tokenCreatedAt ? 'Plugin token' : `Plugin token – none yet${state?.pluginConnected ? '' : ', the plugin cannot connect'}`
            }
          >
            <KeyRound className={cn('size-4', !user.tokenCreatedAt && 'text-amber-300')} />
          </Button>
          {user.admin && (
            <Button variant="ghost" size="icon" asChild title="Admin: airport configs">
              <a href="/admin">
                <Settings className="size-4" />
              </a>
            </Button>
          )}
          <Button variant="ghost" size="icon" onClick={logout} title="Log out">
            <LogOut className="size-4" />
          </Button>
        </span>
      </div>
    </header>
  );
}

/** Own one-second tick, so the rest of the page keeps its slower update. */
function UtcClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <time className="ml-2 font-mono text-lg tabular-nums" dateTime={now.toISOString()} title="UTC">
      {now.toISOString().slice(11, 19)}z
    </time>
  );
}

const ATIS_BLINK_MS = 30_000;

/** Current ATIS letter(s); a new letter blinks for 30 s so the change is not missed. */
function AtisCodes({ atis }: { atis?: Atis[] }) {
  if (!atis?.length)
    return (
      <span className="ml-2 font-mono text-lg text-muted-foreground" title="No ATIS online in the VATSIM feed">
        <span className="font-sans text-xs">ATIS</span> –
      </span>
    );
  return (
    <span className="ml-2 flex items-baseline gap-3">
      {atis.map((a) => (
        <AtisCode key={a.callsign} atis={a} />
      ))}
    </span>
  );
}

function AtisCode({ atis }: { atis: Atis }) {
  const prev = useRef(atis.code);
  const [blink, setBlink] = useState(false);
  useEffect(() => {
    const was = prev.current;
    prev.current = atis.code;
    // first letter of a station that just came online is no "change"
    if (!was || !atis.code || was === atis.code) return;
    setBlink(true);
    const t = setTimeout(() => setBlink(false), ATIS_BLINK_MS);
    return () => {
      clearTimeout(t);
      setBlink(false);
    };
  }, [atis.code]);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex items-baseline gap-1.5">
          <span className="text-xs text-muted-foreground">{atis.kind ?? 'ATIS'}</span>
          <span
            className={cn(
              'rounded px-1 font-mono text-lg font-semibold',
              blink && 'animate-pulse bg-amber-400/20 text-amber-300 ring-1 ring-amber-400 ring-inset',
            )}
          >
            {atis.code ?? '?'}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-xl text-left">
        <p className="mb-1 font-semibold">{atis.callsign}</p>
        {atis.text.length ? (
          atis.text.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: ATIS lines may repeat, their order is their identity
            <p key={i} className="font-mono">
              {line}
            </p>
          ))
        ) : (
          <p>No ATIS text in the VATSIM feed.</p>
        )}
      </TooltipContent>
    </Tooltip>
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

/** vSID areas and custom rules behind one button; the button shows which are on. */
function SidToggles({
  toggles,
  onSettings,
  disabled,
}: {
  toggles: StateMessage['toggles'];
  onSettings: Props['onSettings'];
  disabled: boolean;
}) {
  const areas = Object.entries(toggles.areas);
  const rules = Object.entries(toggles.customRules);
  if (!areas.length && !rules.length) return null;
  const on = [...areas, ...rules].filter(([, v]) => v).map(([n]) => n);
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button variant="ghost" size="sm" className="gap-2" title={on.length ? `On: ${on.join(', ')}` : 'All areas and rules off'}>
          <SlidersHorizontal className="size-4" /> Areas &amp; rules
          <span className="text-xs text-muted-foreground tabular-nums">
            {on.length}/{areas.length + rules.length}
          </span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 space-y-3 rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md"
        >
          {areas.length > 0 && (
            <Group label="Areas">
              {areas.map(([name, v]) => (
                <Toggle key={name} label={name} checked={v} onChange={(c) => onSettings({ areas: { [name]: c } })} disabled={disabled} />
              ))}
            </Group>
          )}
          {rules.length > 0 && (
            <Group label="Rules">
              {rules.map(([name, v]) => (
                <Toggle
                  key={name}
                  label={name}
                  checked={v}
                  onChange={(c) => onSettings({ customRules: { [name]: c } })}
                  disabled={disabled}
                />
              ))}
            </Group>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Which aprons are staffed: follows ES (a controller on the apron frequency), the controller can override. */
function ApronToggles({
  aprons,
  onSettings,
  disabled,
}: {
  aprons: StateMessage['aprons'];
  onSettings: Props['onSettings'];
  disabled: boolean;
}) {
  if (!aprons.length) return null;
  const on = aprons.filter((a) => a.on);
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="gap-2"
          title={on.length ? `Staffed: ${on.map((a) => a.name).join(', ')}` : 'No apron staffed'}
        >
          <RadioTower className="size-4" /> Aprons
          <span className="text-xs text-muted-foreground tabular-nums">
            {on.length}/{aprons.length}
          </span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 space-y-3 rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md"
        >
          <Group label="Aprons (from EuroScope, switch to override)">
            {aprons.map((a) => (
              <Toggle
                key={a.frequency}
                label={`${a.name} ${a.frequency}${a.on !== a.online ? ' (manual)' : a.online ? ' (online)' : ''}`}
                checked={a.on}
                // switching back to what ES says drops the override
                onChange={(c) => onSettings({ aprons: { [a.frequency]: c === a.online ? null : c } })}
                disabled={disabled}
              />
            ))}
          </Group>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The plugin's Hoppie DCL station: on / off, and the logon code while the plugin has none (or to change it). */
function DclSwitch({
  datalink,
  source,
  disabled,
  onDatalink,
}: {
  datalink: NonNullable<StateMessage['datalink']>;
  source: 'server' | 'topsky';
  disabled: boolean;
  onDatalink: Props['onDatalink'];
}) {
  const [code, setCode] = useState('');
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean }>();
  const online = datalink.enabled && datalink.status === 'online';
  const busy = !datalink.enabled && datalink.busy;
  const run = (req: Parameters<Props['onDatalink']>[0], done: string) =>
    onDatalink(req).then((r) => {
      setNote(r.ok ? { text: done } : { text: r.error ?? 'failed', error: true });
      return r.ok;
    });
  const saveCode = async () => {
    if (!(await run({ type: 'setHoppieLogon', code: code.trim() }, 'Stored in EuroScope – save the EuroScope settings to keep it.')))
      return;
    setCode('');
    setEditing(false);
  };
  return (
    <Popover.Root
      onOpenChange={(o) => {
        if (o) return;
        setNote(undefined);
        setEditing(false);
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          title={
            busy
              ? `Hoppie DCL station ${datalink.station} is online elsewhere (TopSky or another controller)`
              : `Hoppie DCL station ${datalink.station}: ${datalink.status}`
          }
          className={cn(
            'flex items-center gap-1.5 rounded px-1 hover:bg-accent',
            (datalink.enabled && !online) || busy ? 'font-medium text-amber-300' : 'text-muted-foreground',
          )}
        >
          <span
            className={cn('size-2 rounded-full', !datalink.enabled ? 'bg-muted-foreground/50' : online ? 'bg-emerald-500' : 'bg-amber-400')}
          />
          DCL {datalink.enabled ? datalink.station : 'off'}
          {datalink.enabled && !online && ` – ${datalink.status}`}
          {busy && ` – ${datalink.station} in use`}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          className="z-50 w-80 space-y-3 rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md"
        >
          <Toggle
            label={`DCL station ${datalink.station}`}
            checked={datalink.enabled}
            onChange={(on) => run({ type: 'setDcl', on }, on ? 'DCL on' : 'DCL off')}
            disabled={disabled || !datalink.logon}
          />
          {busy && (
            <p className="text-xs text-amber-300">
              {datalink.station} is already online at Hoppie (TopSky or another controller). Switching on fails until it logs off.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            PDC text from {source === 'server' ? 'the admin area' : 'TopSkyCPDLC.txt'}. Do not switch on while TopSky’s DCL runs on the same
            station: Hoppie hands each message to only one of them.
          </p>
          {!datalink.logon || editing ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                saveCode();
              }}
            >
              <div className="text-xs text-muted-foreground">
                {datalink.logon ? 'New Hoppie logon code' : 'The plugin has no Hoppie logon code yet'}
              </div>
              <div className="flex gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  className={cn(input, 'min-w-0 flex-1 font-mono')}
                  placeholder="Hoppie logon code"
                  aria-label="Hoppie logon code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  disabled={disabled}
                />
                <Button type="submit" size="sm" disabled={disabled || !/^[A-Za-z0-9]{4,32}$/.test(code.trim())}>
                  Save
                </Button>
              </div>
            </form>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)} disabled={disabled}>
              Change logon code
            </Button>
          )}
          {note && <p className={cn('text-xs', note.error ? 'text-red-300' : 'text-muted-foreground')}>{note.text}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="text-xs text-muted-foreground">{label}</div>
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
  disabled,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange(v: boolean): void;
  className?: string;
  /** read-only: shown, not switchable */
  disabled?: boolean;
}) {
  return (
    <label className={cn('flex items-center gap-1.5', disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
      <Switch checked={checked} onCheckedChange={onChange} className={className} aria-label={label} disabled={disabled} />
      <span className={cn(checked ? 'text-foreground' : 'text-muted-foreground')}>{label}</span>
      {hint && <Kbd>{hint}</Kbd>}
    </label>
  );
}
