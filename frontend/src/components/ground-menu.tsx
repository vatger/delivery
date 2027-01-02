import { CommandDialog, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import type { Row } from '@/lib/flight-status';
import type { GroundStateCode } from '@/lib/protocol';

// Texts as the Ground Radar plugin shows them; the code is broadcast to ES and GRP on every client.
// No DE-ICE: with CDM de-icing goes through the CDM menu, a DE-ICE ground state only parks the flight before start-up.
const STATES: { code: GroundStateCode; label: string }[] = [
  { code: 'NSTS', label: 'No state' },
  { code: 'ONFREQ', label: 'ON FREQ' },
  { code: 'ST-UP', label: 'START UP' },
  { code: 'PUSH', label: 'PUSH' },
  { code: 'TAXI', label: 'TAXI' },
  { code: 'LINEUP', label: 'LINE UP' },
  { code: 'DEPA', label: 'TAKE OFF' },
];

/** Sets any ground state of one flight by hand. Type to filter, Enter sets it. */
export function GroundMenu({ row, onClose, onPick }: { row?: Row; onClose(): void; onPick(code: GroundStateCode, label: string): void }) {
  const now = row?.flight.groundState || 'NSTS';
  return (
    <CommandDialog
      open={!!row}
      onOpenChange={(o) => !o && onClose()}
      title={`Ground state of ${row?.flight.callsign ?? ''}`}
      description="Ground state (EuroScope / Ground Radar plugin)"
      className="sm:max-w-sm"
    >
      <div className="flex items-center gap-3 border-b py-2 pr-12 pl-3 text-sm">
        <span className="font-mono font-semibold">{row?.flight.callsign}</span>
        <span className="text-muted-foreground">Ground state</span>
      </div>
      <CommandInput autoFocus placeholder="Type to filter …" />
      <CommandList>
        <CommandGroup>
          {STATES.map((s) => (
            <CommandItem key={s.code} value={s.label} onSelect={() => onPick(s.code, s.label)}>
              <span className="flex-1">{s.label}</span>
              {s.code === now && <span className="text-xs text-muted-foreground">current</span>}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
