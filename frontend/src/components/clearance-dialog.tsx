import { useRef } from 'react';
import { TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { type Row, formatAltitude } from '@/lib/flight-status';
import { cn } from '@/lib/utils';

interface Props {
  row?: Row;
  transAlt: number;
  onClose(): void;
  onConfirm(row: Row): void;
}

/**
 * Last look before the clearance goes out (or, on a cleared flight, before it is revoked).
 * Enter confirms (held-down Enter from the list is ignored), Esc goes back.
 */
export function ClearanceDialog({ row, transAlt, onClose, onConfirm }: Props) {
  const content = useRef<HTMLDivElement>(null);
  const f = row?.flight;
  const revoke = row?.status === 'cleared';
  // A cleared flight shows what ES has; an open one what the clearance will contain.
  const plan = revoke && row?.current ? { ...row.current, initial: f!.clearedAlt } : row?.plan;
  const canConfirm = !!row && (revoke || !!plan);

  const changes: string[] = [];
  const warnings: string[] = [];
  if (row && plan && !revoke) {
    if (row.current?.sid !== plan.sid || row.current?.rwy !== plan.rwy || !row.explicit) changes.push(`route → ${plan.sid}/${plan.rwy}`);
    if (f && f.clearedAlt !== plan.initial) changes.push(`cleared altitude → ${formatAltitude(plan.initial, transAlt)}`);
    changes.push('clearance flag');
    if (f && !f.squawk) warnings.push('No squawk assigned.');
    if (row.best && (row.best.sid !== plan.sid || row.best.rwy !== plan.rwy)) warnings.push(`Differs from the suggestion ${row.best.sid}/${row.best.rwy}.`);
    const candidate = f?.suggestion.candidates.find((c) => c.sid === plan.sid && c.rwy === plan.rwy);
    if (candidate && !candidate.equipOk) warnings.push('SID does not fit the aircraft equipment.');
  }

  return (
    <Dialog open={!!row} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        ref={content}
        tabIndex={-1}
        className="outline-none sm:max-w-xl"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          content.current?.focus();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat && row && canConfirm) onConfirm(row);
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="font-mono text-xl tracking-wide">
            {f?.callsign}
            {revoke && <span className="ml-3 font-sans text-base font-medium text-red-300">revoke clearance?</span>}
          </DialogTitle>
          <DialogDescription>{revoke ? 'The flight goes back to the open list.' : 'Check the clearance, then confirm.'}</DialogDescription>
        </DialogHeader>

        {f && plan ? (
          <dl className={cn('grid grid-cols-3 gap-x-6 gap-y-3 rounded-lg border bg-muted/30 p-4', revoke && 'opacity-70')}>
            <Field label="Destination" value={f.dest} />
            <Field label="SID" value={plan.sid} />
            <Field label="Runway" value={plan.rwy} />
            <Field label="Initial climb" value={plan.initial > 0 ? formatAltitude(plan.initial, transAlt) : '–'} />
            <Field label="Squawk" value={f.squawk || '––––'} warn={!f.squawk} />
            {f.cdm?.tsat ? (
              <Field label="TSAT" value={`${f.cdm.tsat}Z`} />
            ) : (
              <Field label="EOBT" value={f.eobt ? `${f.eobt}Z` : '–'} />
            )}
          </dl>
        ) : (
          !revoke && <p className="text-sm text-red-300">No SID for this flight yet – pick one first (S).</p>
        )}

        {warnings.length > 0 && (
          <ul className="space-y-1 text-sm text-amber-300">
            {warnings.map((w) => (
              <li key={w} className="flex items-center gap-2">
                <TriangleAlert className="size-4 shrink-0" /> {w}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          Writes to EuroScope: {revoke ? 'clearance flag off (route, altitude and squawk stay)' : changes.join(', ')}.
        </p>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} className="gap-2">
            Cancel <Kbd>Esc</Kbd>
          </Button>
          <Button
            disabled={!canConfirm}
            onClick={() => row && onConfirm(row)}
            className={cn('gap-2 text-white', revoke ? 'bg-red-600 hover:bg-red-500' : 'bg-emerald-600 hover:bg-emerald-500')}
          >
            {revoke ? 'Revoke clearance' : 'Confirm clearance'} <Kbd className="bg-white/20 text-white">⏎</Kbd>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={warn ? 'font-mono text-lg text-amber-300' : 'font-mono text-lg font-semibold'}>{value}</dd>
    </div>
  );
}
