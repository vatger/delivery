import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Kbd } from '@/components/ui/kbd';
import { formatAltitude, type Row } from '@/lib/flight-status';
import type { StateMessage } from '@/lib/protocol';
import { cn } from '@/lib/utils';

interface Props {
  row?: Row;
  rwy?: string;
  state?: StateMessage;
  onClose(): void;
  onPick(sid: string, rwy: string, initial: number): void;
  onChangeRwy(): void;
}

/** SIDs of one runway: rule matches first, then every other SID from that runway. Type to filter, Enter assigns. */
export function SidPicker({ row, rwy, state, onClose, onPick, onChangeRwy }: Props) {
  const open = !!row && !!rwy && !!state;
  const transAlt = state?.airportInfo.transAlt ?? 0;
  const seen = new Set<string>();
  const matching = (row?.flight.suggestion.candidates ?? []).filter((c) => {
    if (c.rwy !== rwy || seen.has(c.sid)) return false;
    seen.add(c.sid);
    return true;
  });
  // Same departure fix first (the route starts there), then the rest of the runway's SIDs.
  const base = row?.best?.base ?? row?.current?.sid.replace(/\d[A-Z]$/, '');
  const fromRwy = (state?.allSids ?? []).filter((s) => rwy && s.rwys.includes(rwy) && !seen.has(s.sid));
  const sameBase = fromRwy.filter((s) => base && s.sid.startsWith(base)).sort((a, b) => a.sid.localeCompare(b.sid));
  const others = fromRwy.filter((s) => !sameBase.includes(s)).sort((a, b) => a.sid.localeCompare(b.sid));
  const bestOverall = row?.best;

  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`SID for ${row?.flight.callsign ?? ''}`}
      description="Pick a SID"
      className="sm:max-w-lg"
    >
      <div className="flex items-center gap-3 border-b py-2 pr-12 pl-3 text-sm">
        <span className="font-mono font-semibold">{row?.flight.callsign}</span>
        <span className="text-muted-foreground">Runway</span>
        <span className="font-mono font-semibold">{rwy}</span>
        {/* not focusable: the dialog must focus the filter input first, or Tab only moves focus there */}
        <button
          type="button"
          tabIndex={-1}
          onClick={onChangeRwy}
          className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          change runway <Kbd>Tab</Kbd>
        </button>
      </div>
      <CommandInput
        autoFocus
        placeholder="Type to filter SIDs …"
        onKeyDown={(e) => {
          if (e.key === 'Tab') {
            e.preventDefault();
            onChangeRwy();
          }
        }}
      />
      <CommandList className="max-h-[60vh]">
        <CommandEmpty>No SID from runway {rwy}.</CommandEmpty>
        {matching.length > 0 && (
          <CommandGroup heading="Matching rules">
            {matching.map((c) => {
              const isBest = bestOverall?.sid === c.sid && bestOverall.rwy === c.rwy;
              return (
                <CommandItem
                  key={c.sid}
                  value={`${c.sid} matching`}
                  disabled={c.sid.includes('?')}
                  onSelect={() => onPick(c.sid, c.rwy, c.initial)}
                  className="font-mono"
                >
                  <span className={cn('w-24', isBest && 'text-amber-300')}>{c.sid}</span>
                  <span className="w-20 text-muted-foreground">{formatAltitude(c.initial, transAlt)}</span>
                  {isBest && <span className="font-sans text-xs text-amber-300">suggested</span>}
                  {!c.equipOk && <span className="font-sans text-xs text-red-300">equipment mismatch</span>}
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}
        {sameBase.length > 0 && (
          <CommandGroup heading={`Other ${base} SIDs from ${rwy}`}>
            {sameBase.map((s) => (
              <CommandItem
                key={s.sid}
                value={s.sid}
                disabled={s.sid.includes('?')}
                onSelect={() => rwy && onPick(s.sid, rwy, s.initial)}
                className="font-mono"
              >
                <span className="w-24">{s.sid}</span>
                <span className="w-20 text-muted-foreground">{formatAltitude(s.initial, transAlt)}</span>
                {s.sid.includes('?') && <span className="font-sans text-xs text-muted-foreground">not in sector file</span>}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {others.length > 0 && (
          <CommandGroup heading={`Other SIDs from ${rwy}`}>
            {others.map((s) => (
              <CommandItem
                key={s.sid}
                value={s.sid}
                disabled={s.sid.includes('?')}
                onSelect={() => rwy && onPick(s.sid, rwy, s.initial)}
                className="font-mono"
              >
                <span className="w-24">{s.sid}</span>
                <span className="w-20 text-muted-foreground">{formatAltitude(s.initial, transAlt)}</span>
                {s.sid.includes('?') && <span className="font-sans text-xs text-muted-foreground">not in sector file</span>}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </CommandDialog>
  );
}

/** Runway first: active departure runways on top, each with the SID the rules would pick there. */
export function RwyPicker({
  row,
  state,
  onClose,
  onPick,
}: {
  row?: Row;
  state?: StateMessage;
  onClose(): void;
  onPick(rwy: string): void;
}) {
  const open = !!row && !!state;
  const dep = state?.settings.depRwys ?? [];
  const arr = state?.settings.arrRwys ?? [];
  const all = state?.airportInfo.runways ?? [];
  const ordered = [...dep, ...all.filter((r) => !dep.includes(r))];
  const transAlt = state?.airportInfo.transAlt ?? 0;
  const bestOn = (rwy: string) => row?.flight.suggestion.candidates.find((c) => c.rwy === rwy && c.equipOk);
  const current = row?.plan?.rwy;

  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Runway for ${row?.flight.callsign ?? ''}`}
      description="Pick a runway"
      className="sm:max-w-md"
    >
      <div className="border-b px-3 py-2 text-sm">
        <span className="font-mono font-semibold">{row?.flight.callsign}</span>{' '}
        <span className="text-muted-foreground">– runway, then SID</span>
      </div>
      <CommandInput placeholder="Runway …" />
      <CommandList>
        <CommandEmpty>No runway.</CommandEmpty>
        <CommandGroup>
          {ordered.map((rwy) => {
            const b = bestOn(rwy);
            const active = dep.includes(rwy);
            return (
              <CommandItem key={rwy} value={rwy} onSelect={() => onPick(rwy)} className={cn('font-mono', !active && 'opacity-60')}>
                <span className={cn('w-12 font-semibold', rwy === current && 'text-amber-300')}>{rwy}</span>
                <span className="w-24">{b?.sid ?? <span className="text-muted-foreground">–</span>}</span>
                <span className="w-16 text-muted-foreground">{b ? formatAltitude(b.initial, transAlt) : ''}</span>
                <span className="font-sans text-xs text-muted-foreground">
                  {active ? 'departure' : arr.includes(rwy) ? 'arrival only' : 'inactive'}
                </span>
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
