import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Row } from '@/lib/flight-status';
import type { FlightPlanField, FlightView } from '@/lib/protocol';
import { cn } from '@/lib/utils';

/** The fields in dialog order; wide ones take a full row. */
const FIELDS: { field: FlightPlanField; label: string; hint: string; wide?: boolean; get(f: FlightView): string }[] = [
  { field: 'planType', label: 'Rules', hint: 'I, V, Y, Z', get: (f) => f.planType ?? '' },
  { field: 'acftInfo', label: 'Aircraft', hint: 'type/WTC-equipment/transponder', get: (f) => f.acftInfo },
  { field: 'tas', label: 'TAS', hint: 'knots', get: (f) => (f.tas ? String(f.tas) : '') },
  { field: 'origin', label: 'Origin', hint: 'ICAO', get: (f) => f.origin },
  { field: 'dest', label: 'Destination', hint: 'ICAO', get: (f) => f.dest },
  { field: 'alternate', label: 'Alternate', hint: 'ICAO', get: (f) => f.alternate ?? '' },
  { field: 'rfl', label: 'RFL', hint: 'feet, e.g. 35000', get: (f) => String(f.rfl) },
  { field: 'eobt', label: 'EOBT', hint: 'HHMM', get: (f) => f.eobt ?? '' },
  { field: 'enroute', label: 'EET', hint: 'HHMM', get: (f) => f.enroute ?? '' },
  { field: 'endurance', label: 'Endurance', hint: 'HHMM', get: (f) => f.endurance ?? '' },
  { field: 'route', label: 'Route', hint: '', wide: true, get: (f) => f.route },
  { field: 'remarks', label: 'Remarks', hint: '', wide: true, get: (f) => f.remarks ?? '' },
];

const input =
  'w-full rounded-md border bg-transparent px-2 py-1 font-mono text-sm uppercase focus:outline-none focus:ring-2 focus:ring-ring';

/**
 * The ES flight plan of one flight, every field ES lets a plugin write. Save sends only the changed fields,
 * one by one; the dialog stays open when one fails (the reason is in the footer).
 */
export function FlightPlanDialog({
  row,
  onClose,
  onSave,
}: {
  row?: Row;
  onClose(): void;
  /** writes one field; false when it failed (the reason is in the footer) */
  onSave(row: Row, field: FlightPlanField, value: string): Promise<boolean>;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  /** what ES had when the dialog opened, or what was saved since: only fields that differ from it are sent */
  const [base, setBase] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const f = row?.flight;
  // line breaks typed into route/remarks become spaces: ES fields are one line
  const norm = (v: string | undefined) => (v ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
  // fresh values each time the dialog opens for a flight
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on open / another flight, not on every snapshot
  useEffect(() => {
    if (!f) return;
    const loaded = Object.fromEntries(FIELDS.map((x) => [x.field, x.get(f)]));
    setValues(loaded);
    setBase(loaded);
  }, [f?.callsign]);

  if (!row || !f) return <Dialog open={false} />;
  const changes = FIELDS.map((x) => [x.field, norm(values[x.field])] as [FlightPlanField, string]).filter(
    ([field, v]) => v !== norm(base[field]),
  );
  const save = async () => {
    setBusy(true);
    for (const [field, value] of changes) {
      if (!(await onSave(row, field, value))) return setBusy(false);
      setBase((b) => ({ ...b, [field]: value })); // saved: not sent again on the next try
    }
    setBusy(false);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="font-mono">Flight plan {f.callsign}</DialogTitle>
          <DialogDescription>
            Changes go straight into the EuroScope flight plan. Values another controller changes meanwhile are overwritten only for fields
            you changed.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid grid-cols-5 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (changes.length && !busy) save();
          }}
        >
          {FIELDS.map((x) => {
            const changed = changes.some(([field]) => field === x.field);
            const props = {
              id: `fp-${x.field}`,
              'aria-label': x.label,
              value: values[x.field] ?? '',
              placeholder: x.hint,
              spellCheck: false,
              className: cn(input, changed && 'border-amber-400/70'),
            };
            return (
              <label
                key={x.field}
                htmlFor={props.id}
                className={cn('flex flex-col gap-1 text-xs text-muted-foreground', x.wide && 'col-span-5')}
              >
                {x.label}
                {x.wide ? (
                  <textarea
                    {...props}
                    rows={x.field === 'route' ? 3 : 2}
                    onChange={(e) => setValues({ ...values, [x.field]: e.target.value })}
                  />
                ) : (
                  <input {...props} onChange={(e) => setValues({ ...values, [x.field]: e.target.value })} />
                )}
              </label>
            );
          })}
          <div className="col-span-5 flex items-center justify-end gap-2">
            <span className="mr-auto text-xs text-muted-foreground">
              {changes.length ? `${changes.length} field${changes.length > 1 ? 's' : ''} changed` : 'nothing changed'}
            </span>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!changes.length || busy}>
              Save to ES
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
