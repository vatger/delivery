import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { type Row, STATUS_COLOR } from '@/lib/flight-status';
import { cn } from '@/lib/utils';

/** "/" – jump to a flight by typing part of its callsign or destination; finds cleared flights too. */
export function JumpDialog({
  open,
  rows,
  onClose,
  onJump,
}: {
  open: boolean;
  rows: Row[];
  onClose(): void;
  onJump(callsign: string): void;
}) {
  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Find flight"
      description="Type a callsign or destination"
      className="sm:max-w-md"
    >
      <CommandInput placeholder="Callsign or destination …" />
      <CommandList>
        <CommandEmpty>No flight found.</CommandEmpty>
        <CommandGroup>
          {rows.map((r) => (
            <CommandItem
              key={r.flight.callsign}
              value={`${r.flight.callsign} ${r.flight.dest}`}
              onSelect={() => onJump(r.flight.callsign)}
              className="font-mono"
            >
              <span className={cn('h-4 w-1 rounded-full', STATUS_COLOR[r.status].stripe)} />
              <span className="w-24 font-semibold">{r.flight.callsign}</span>
              <span className="w-14 text-muted-foreground">{r.flight.dest}</span>
              <span className="text-muted-foreground">{r.flight.eobt}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
