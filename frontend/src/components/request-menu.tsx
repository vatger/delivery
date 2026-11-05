import { CommandDialog, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import type { Row } from '@/lib/flight-status';
import { VSID_REQUESTS, type VsidRequest } from '@/lib/protocol';

/** vSID's request menu for one flight; the request goes out like vSID's own, to every vSID user. */
export function RequestMenu({ row, onClose, onPick }: { row?: Row; onClose(): void; onPick(request: VsidRequest): void }) {
  const now = row?.flight.request?.type;
  return (
    <CommandDialog
      open={!!row}
      onOpenChange={(o) => !o && onClose()}
      title={`vSID request of ${row?.flight.callsign ?? ''}`}
      description="vSID request"
      className="sm:max-w-sm"
    >
      <div className="flex items-center gap-3 border-b py-2 pr-12 pl-3 text-sm">
        <span className="font-mono font-semibold">{row?.flight.callsign}</span>
        <span className="text-muted-foreground">vSID request</span>
      </div>
      <CommandInput autoFocus placeholder="Type to filter …" />
      <CommandList>
        <CommandGroup>
          {VSID_REQUESTS.map((r) => (
            <CommandItem key={r} value={r} onSelect={() => onPick(r)}>
              <span className="flex-1">{r}</span>
              {r.toLowerCase() === now && <span className="text-xs text-muted-foreground">current</span>}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
