import { CircleHelp, KeyRound, LogOut, Plug, RadioTower, Settings, SlidersHorizontal } from 'lucide-react';
import { Popover } from 'radix-ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { logout, type User } from '@/lib/auth';
import type { Row } from '@/lib/flight-status';
import type { Atis, StateMessage, UiRequest } from '@/lib/protocol';
import { cn } from '@/lib/utils';

interface Props {
  state?: StateMessage;
  connected: boolean;
  rows: Row[];
  user: User;
  dclSound: boolean;
  onDclSound(v: boolean): void;
  onSettings(patch: Omit<Extract<UiRequest, { type: 'settings' }>, 'type'>): void;
  onHelp(): void;
  onToken(): void;
  onPluginHelp(): void;
}

// from start-up until line-up, i.e. on the way to the holding point
const TOWARDS_HOLDING: string[] = ['ST-UP', 'PUSH', 'TAXI', 'DE-ICE'];

/** flights towards the holding point per runway; active DEP runways always show, even at 0 */
function perRunway(rows: Row[], depRwys: string[] = []) {
  const counts: Record<string, number> = Object.fromEntries(depRwys.map((r) => [r, 0]));
  for (const r of rows) {
    const rwy = r.current?.rwy || r.flight.rwy;
    if (rwy && TOWARDS_HOLDING.includes(r.flight.groundState)) counts[rwy] = (counts[rwy] ?? 0) + 1;
  }
  return counts;
}

export function TopBar({ state, connected, rows, user, dclSound, onDclSound, onSettings, onHelp, onToken, onPluginHelp }: Props) {
  const s = state?.settings;
  return (
    <header className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b px-4 py-2.5">
      <div className="flex items-baseline gap-2">
        <h1 className="font-mono text-lg font-semibold tracking-wider">{state?.airport ?? '····'}</h1>
        <span className="text-sm text-muted-foreground">Delivery</span>
        <UtcClock />
        <AtisCodes atis={state?.atis} />
      </div>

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
        {state?.pluginConnected && state.datalink?.enabled && state.dcl?.source && (
          <span
            title={`Hoppie DCL station ${state.datalink.station}: ${state.datalink.status}. PDC text from ${state.dcl.source === 'server' ? 'the admin area' : 'TopSkyCPDLC.txt'}. Switch with .delivery dcl on/off`}
            className={cn(
              'flex items-center gap-1.5',
              state.datalink.status === 'online' ? 'text-muted-foreground' : 'font-medium text-amber-300',
            )}
          >
            <span className={cn('size-2 rounded-full', state.datalink.status === 'online' ? 'bg-emerald-500' : 'bg-amber-400')} />
            DCL {state.datalink.station}
            {state.datalink.status !== 'online' && ` – ${state.datalink.status}`}
          </span>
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
        title="Start-up given until line-up, per runway"
      >
        {Object.entries(perRunway(rows, s?.depRwys)).map(([rwy, n]) => (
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
        {state && (
          <span title="The best SID, runway and initial climb are written into EuroScope; SIDs picked by hand stay">
            <Toggle label="Auto SID" checked={state.autoSid} onChange={(v) => onSettings({ autoSid: v })} disabled={!!state.readOnly} />
          </span>
        )}
        {state && (
          <span className="flex items-center gap-1.5" title="New flights get a code from CCAMS or TopSky in EuroScope">
            <Toggle
              label="Auto squawk"
              checked={state.squawk.auto}
              onChange={(v) => onSettings({ autoSquawk: v })}
              disabled={!!state.readOnly}
            />
            <span className={cn('text-xs', state.squawk.providers.length ? 'text-muted-foreground' : 'text-amber-300')}>
              {state.squawk.providers.length
                ? state.squawk.providers.map((p) => (p === 'ccams' ? 'CCAMS' : 'TopSky')).join(' / ')
                : 'no CCAMS/TopSky'}
            </span>
          </span>
        )}
        <span title="Chime on a new DCL request or silent start-up request from the VDGS (this browser only)">
          <Toggle label="Request sound" checked={dclSound} onChange={onDclSound} />
        </span>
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
                key={a.id}
                label={`${a.name} ${a.frequency}${a.on !== a.online ? ' (manual)' : a.online ? ' (online)' : ''}`}
                checked={a.on}
                // switching back to what ES says drops the override
                onChange={(c) => onSettings({ aprons: { [a.id]: c === a.online ? null : c } })}
                disabled={disabled}
              />
            ))}
          </Group>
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
