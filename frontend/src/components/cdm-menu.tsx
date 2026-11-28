import { useEffect, useState } from 'react';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Kbd } from '@/components/ui/kbd';
import type { Row } from '@/lib/flight-status';
import type { CdmAction } from '@/lib/protocol';

interface Item {
  action: CdmAction;
  label: string;
  /** direct key outside the menu */
  key?: string;
  /** asks for a time (HHMM) first; returns the value to start with */
  time?: (row: Row) => string | undefined;
}

// The CDM plugin's own tag functions (rpuig2001/CDM); it does the work and gives no feedback.
const GROUPS: { heading: string; items: Item[] }[] = [
  {
    heading: 'Ready',
    items: [
      { action: 'readyTobt', label: 'TOBT now (Ready TOBT)', key: 'T' },
      { action: 'toggleAsrt', label: 'ASRT on / off (Ready start-up)' },
      { action: 'asrtRea', label: 'ASRT + REA on / off', key: 'E' },
      { action: 'setRea', label: 'Set REA', key: 'N' },
      { action: 'removeRea', label: 'Remove REA', key: 'Shift+N' },
    ],
  },
  {
    heading: 'TOBT / EOBT',
    items: [
      { action: 'setTobt', label: 'Set TOBT (empty removes it)', key: 'B', time: (r) => r.flight.cdm?.tobt },
      { action: 'eobtToTobt', label: 'EOBT as TOBT' },
      { action: 'readyEobt', label: 'EOBT now (Ready EOBT)' },
      { action: 'setEobt', label: 'Set EOBT', time: (r) => r.flight.eobt },
    ],
  },
  {
    heading: 'TSAC',
    items: [
      { action: 'addTsac', label: 'TSAT as TSAC' },
      { action: 'setTsac', label: 'Set TSAC', time: (r) => r.flight.cdm?.tsac ?? r.flight.cdm?.tsat },
      { action: 'removeTsac', label: 'Remove TSAC' },
    ],
  },
  {
    heading: 'De-icing',
    items: [
      { action: 'deiceNone', label: 'No de-icing' },
      { action: 'deiceStand', label: 'De-icing on stand' },
      { action: 'deiceRemote1', label: 'Remote de-icing 1' },
      { action: 'deiceRemote2', label: 'Remote de-icing 2' },
      { action: 'deiceRemote3', label: 'Remote de-icing 3' },
      { action: 'deiceRemote4', label: 'Remote de-icing 4' },
      { action: 'deiceRemote5', label: 'Remote de-icing 5' },
    ],
  },
  {
    heading: 'CTOT',
    items: [
      { action: 'setManualCtot', label: 'Set manual CTOT', time: (r) => r.flight.cdm?.ctot },
      { action: 'removeManualCtot', label: 'Remove manual CTOT' },
      { action: 'removeCtot', label: 'Remove CTOT' },
      { action: 'disableCtot', label: 'CDM network off for this flight' },
      { action: 'enableCtot', label: 'CDM network on for this flight' },
      { action: 'evSlotToTobt', label: 'Event slot as TOBT' },
      { action: 'evSlotToCtot', label: 'Event slot as manual CTOT' },
      { action: 'setCdt', label: 'Set CDT', time: (r) => r.flight.cdm?.ttot },
    ],
  },
  {
    heading: 'CTOC',
    items: [
      { action: 'addCtoc', label: 'CTOT as CTOC' },
      { action: 'setCtoc', label: 'Set CTOC', time: (r) => r.flight.cdm?.ctot },
      { action: 'removeCtoc', label: 'Remove CTOC' },
    ],
  },
];

const HHMM = /^([01]\d|2[0-3])[0-5]\d$/;

/** All CDM plugin functions for one flight. Type to filter, Enter runs; functions with a time ask for it first. */
export function CdmMenu({
  row,
  problem,
  onClose,
  onRun,
}: {
  row?: Row;
  /** why CDM functions cannot run (no CDM master in Delivery), shown on top */
  problem?: string | null;
  onClose(): void;
  onRun(action: CdmAction, label: string, time?: string): void;
}) {
  const [asking, setAsking] = useState<Item>();
  const [value, setValue] = useState('');
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the prompt when another flight is selected
  useEffect(() => setAsking(undefined), [row]);

  const pick = (item: Item) => {
    if (!row) return;
    if (!item.time) return onRun(item.action, item.label);
    setValue(item.time(row) ?? '');
    setAsking(item);
  };
  const valid = asking && (HHMM.test(value) || (value === '' && asking.action === 'setTobt'));

  return (
    <CommandDialog
      open={!!row}
      onOpenChange={(o) => !o && onClose()}
      title={`CDM for ${row?.flight.callsign ?? ''}`}
      description="CDM plugin functions"
      className="sm:max-w-lg"
    >
      <div className="flex items-center gap-3 border-b py-2 pr-12 pl-3 text-sm">
        <span className="font-mono font-semibold">{row?.flight.callsign}</span>
        <span className="text-muted-foreground">{asking ? asking.label : 'CDM'}</span>
      </div>
      {problem && (
        <div role="alert" className="border-b px-3 py-2 text-xs text-amber-300">
          {problem}. CDM functions run only in the CDM master's EuroScope.
        </div>
      )}
      {asking ? (
        <form
          className="flex items-center gap-3 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) onRun(asking.action, `${asking.label.replace(/ \(.*\)$/, '')}${value ? ` ${value}` : ''}`, value);
          }}
          onKeyDown={(e) => {
            // Esc goes back to the list instead of closing the menu
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setAsking(undefined);
            }
          }}
        >
          <input
            autoFocus
            inputMode="numeric"
            maxLength={4}
            placeholder="HHMM"
            value={value}
            onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))}
            aria-label={`${asking.label}, UTC HHMM`}
            className="w-24 rounded-md border bg-transparent px-2 py-1 font-mono text-lg focus:outline-none focus:ring-2 focus:ring-ring"
          />
          <span className="text-xs text-muted-foreground">UTC</span>
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            {valid ? 'send' : 'HHMM'} <Kbd>⏎</Kbd> back <Kbd>Esc</Kbd>
          </span>
        </form>
      ) : (
        <>
          <CommandInput autoFocus placeholder="Type to filter …" />
          <CommandList className="max-h-[60vh]">
            <CommandEmpty>No such CDM function.</CommandEmpty>
            {GROUPS.map((g) => (
              <CommandGroup key={g.heading} heading={g.heading}>
                {g.items.map((item) => (
                  <CommandItem key={item.action} value={`${g.heading} ${item.label}`} onSelect={() => pick(item)}>
                    <span className="flex-1">{item.label}</span>
                    {item.time && <span className="font-mono text-xs text-muted-foreground">{(row && item.time(row)) || '––––'}</span>}
                    {item.key && <Kbd>{item.key}</Kbd>}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </>
      )}
    </CommandDialog>
  );
}
