import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { joinAircraftInfo, splitAircraftInfo } from '@/lib/aircraft-info';
import type { Row } from '@/lib/flight-status';
import type { FlightPlanField, FlightView } from '@/lib/protocol';
import { cn } from '@/lib/utils';

type Key = Exclude<FlightPlanField, 'acftInfo'> | 'type' | 'wtc' | 'equipment';
interface Input {
  key: Key;
  label: string;
  hint?: string;
  /** width class; without one the field fills the row */
  w?: string;
  max?: number;
  options?: string[];
  /** textarea rows */
  rows?: number;
}

/** The dialog in ICAO item order: aircraft (7–10), departure and cruise (13, 15), destination (16, 18, 19). */
const SECTIONS: { title: string; rows: Input[][] }[] = [
  {
    title: 'Aircraft',
    rows: [
      [
        { key: 'planType', label: 'Rules', w: 'w-16', options: ['I', 'V', 'Y', 'Z'] },
        { key: 'type', label: 'Type', hint: 'A320', w: 'w-20', max: 4 },
        { key: 'wtc', label: 'WTC', w: 'w-16', options: ['L', 'M', 'H', 'J'] },
        { key: 'equipment', label: 'Equipment', hint: 'SDE2E3FGHIJ1RWXY/LB1' },
      ],
    ],
  },
  {
    title: 'Departure and cruise',
    rows: [
      [
        { key: 'origin', label: 'ADEP', hint: 'ICAO', w: 'w-20', max: 4 },
        { key: 'eobt', label: 'EOBT', hint: 'HHMM', w: 'w-20', max: 4 },
        { key: 'tas', label: 'TAS', hint: 'kt', w: 'w-20', max: 4 },
        { key: 'rfl', label: 'RFL', hint: 'ft', w: 'w-24', max: 5 },
      ],
      [{ key: 'route', label: 'Route', rows: 3 }],
    ],
  },
  {
    title: 'Destination',
    rows: [
      [
        { key: 'dest', label: 'ADES', hint: 'ICAO', w: 'w-20', max: 4 },
        { key: 'enroute', label: 'EET', hint: 'HHMM', w: 'w-20', max: 4 },
        { key: 'alternate', label: 'ALTN', hint: 'ICAO', w: 'w-20', max: 4 },
        { key: 'endurance', label: 'Endurance', hint: 'HHMM', w: 'w-24', max: 4 },
      ],
      [{ key: 'remarks', label: 'Remarks', rows: 2 }],
    ],
  },
];

type Values = Record<Key, string>;

function load(f: FlightView): Values {
  const acft = splitAircraftInfo(f.acftInfo);
  return {
    planType: f.planType ?? '',
    ...acft,
    tas: f.tas ? String(f.tas) : '',
    origin: f.origin,
    dest: f.dest,
    alternate: f.alternate ?? '',
    rfl: String(f.rfl),
    eobt: f.eobt ?? '',
    enroute: f.enroute ?? '',
    endurance: f.endurance ?? '',
    route: f.route,
    remarks: f.remarks ?? '',
  };
}

// line breaks typed into route/remarks become spaces: ES fields are one line
const norm = (v: string | undefined) => (v ?? '').replace(/\s+/g, ' ').trim().toUpperCase();

/** The ES fields as they are sent: type, WTC and equipment go back together as one aircraft info. */
function wire(v: Values): Record<FlightPlanField, string> {
  const n = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)])) as Values;
  const { type, wtc, equipment, ...rest } = n;
  return { ...rest, acftInfo: joinAircraftInfo({ type, wtc, equipment }) };
}

const input =
  'h-8 w-full rounded-md border bg-transparent px-2 font-mono text-sm uppercase focus:outline-none focus:ring-2 focus:ring-ring';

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
  const [values, setValues] = useState<Values>();
  /** what ES had when the dialog opened, or what was saved since: only fields that differ from it are sent */
  const [base, setBase] = useState<Values>();
  const [busy, setBusy] = useState(false);
  const f = row?.flight;
  // fresh values each time the dialog opens for a flight
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on open / another flight, not on every snapshot
  useEffect(() => {
    if (!f) return;
    setValues(load(f));
    setBase(load(f));
  }, [f?.callsign]);

  if (!row || !f || !values || !base) return <Dialog open={false} />;
  const sent = wire(values);
  const had = wire(base);
  const changes = (Object.keys(sent) as FlightPlanField[]).filter((k) => sent[k] !== had[k]);
  const save = async () => {
    setBusy(true);
    for (const field of changes) {
      if (!(await onSave(row, field, sent[field]))) return setBusy(false);
      // saved: not sent again on the next try
      setBase(
        (b) =>
          b &&
          (field === 'acftInfo'
            ? { ...b, type: values.type, wtc: values.wtc, equipment: values.equipment }
            : { ...b, [field]: values[field] }),
      );
    }
    setBusy(false);
    onClose();
  };

  const field = (x: Input) => {
    const props = {
      id: `fp-${x.key}`,
      'aria-label': x.label,
      value: values[x.key],
      spellCheck: false,
      className: cn(input, norm(values[x.key]) !== norm(base[x.key]) && 'border-amber-400/70'),
      onChange: (e: { target: { value: string } }) => setValues({ ...values, [x.key]: e.target.value }),
    };
    if (x.options) {
      // a value ES has that is not on the list (or none) stays selectable
      const opts = x.options.includes(base[x.key]) ? x.options : [base[x.key], ...x.options];
      return (
        <select {...props}>
          {opts.map((o) => (
            <option key={o} value={o} className="bg-background">
              {o || '–'}
            </option>
          ))}
        </select>
      );
    }
    if (x.rows) return <textarea {...props} rows={x.rows} className={cn(props.className, 'h-auto py-1')} />;
    return <input {...props} placeholder={x.hint} maxLength={x.max} />;
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="font-mono">Flight plan {f.callsign}</DialogTitle>
          <DialogDescription>
            Changes go straight into the EuroScope flight plan. Values another controller changes meanwhile are overwritten only for fields
            you changed.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (changes.length && !busy) save();
          }}
        >
          {SECTIONS.map((s) => (
            <fieldset key={s.title} className="flex flex-col gap-3">
              <legend className="mb-1 text-[11px] text-muted-foreground/70">{s.title}</legend>
              {s.rows.map((r) => (
                <div key={r[0].key} className="flex items-end gap-3">
                  {r.map((x) => (
                    <label
                      key={x.key}
                      htmlFor={`fp-${x.key}`}
                      className={cn('flex flex-col gap-1 text-xs text-muted-foreground', x.w ?? 'flex-1')}
                    >
                      {x.label}
                      {field(x)}
                    </label>
                  ))}
                </div>
              ))}
            </fieldset>
          ))}
          <div className="flex items-center justify-end gap-2 border-t pt-3">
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
