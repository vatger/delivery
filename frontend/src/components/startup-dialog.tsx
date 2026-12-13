import { TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Field } from '@/components/clearance-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { noSquawk, type Row } from '@/lib/flight-status';
import type { StateMessage } from '@/lib/protocol';

interface Props {
  row?: Row;
  frequencies?: StateMessage['startupFrequencies'];
  onClose(): void;
  /** frequency: for a silent VDGS request (through CDM); manual: only ST-UP in ES */
  onConfirm(row: Row, opts: { frequency?: string; manual?: boolean }): void;
}

/**
 * Last look before start-up is given. On a silent VDGS request the CDM plugin tells the pilot the frequency: the
 * stand's apron frequency, or, without one the CDM plugin knows, a pick from its CDMconfig.xml list.
 * Enter approves, O sets only ST-UP in ES (when the CDM plugin does not pass it on), Esc goes back.
 */
export function StartupDialog({ row, frequencies, onClose, onConfirm }: Props) {
  const content = useRef<HTMLDivElement>(null);
  const f = row?.flight;
  const silent = f?.cdm?.request === 'STUP';
  const list = frequencies?.list ?? [];
  const apronFreq = f?.apron?.frequency && list.includes(f.apron.frequency) ? f.apron.frequency : undefined;
  const fallback = frequencies && list.includes(frequencies.own) ? frequencies.own : list[0];
  const [picked, setPicked] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a fresh pick for every flight the dialog opens for
  useEffect(() => setPicked(undefined), [f?.callsign]);
  const frequency = silent ? (apronFreq ?? picked ?? fallback) : undefined;
  const canApprove = !!row && (!silent || !!frequency);
  const approve = () => row && canApprove && onConfirm(row, { frequency });
  const manual = () => row && onConfirm(row, { manual: true });

  return (
    <Dialog open={!!row} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        ref={content}
        tabIndex={-1}
        className="outline-none sm:max-w-lg"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          content.current?.focus();
        }}
        onKeyDown={(e) => {
          if (e.target instanceof HTMLSelectElement && e.key !== 'Enter') return;
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) approve();
          } else if (e.key.toLowerCase() === 'o') {
            e.preventDefault();
            manual();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="font-mono text-xl tracking-wide">
            {f?.callsign}
            <span className="ml-3 font-sans text-base font-medium text-emerald-300">start-up</span>
          </DialogTitle>
          <DialogDescription>
            {silent ? 'Silent start-up request from the VDGS: the pilot gets the frequency there.' : 'Check, then approve start-up.'}
          </DialogDescription>
        </DialogHeader>

        {f && (
          <dl className="grid grid-cols-3 gap-x-6 gap-y-3 rounded-lg border bg-muted/30 p-4">
            <Field
              label="Stand"
              value={f.stand ?? '–'}
              title={f.stand ? undefined : 'No stand known (no position, or not on a GRP stand)'}
            />
            <div className="col-span-2">
              <dt className="text-xs text-muted-foreground">{f.apron ? `Apron: ${f.apron.name}` : 'Apron frequency'}</dt>
              {silent && !apronFreq && list.length > 0 ? (
                <select
                  aria-label="Frequency for the pilot"
                  className="mt-0.5 rounded-md border bg-background px-2 py-1 font-mono text-lg font-semibold focus:outline-none focus:ring-2 focus:ring-ring"
                  value={frequency}
                  onChange={(e) => setPicked(e.target.value)}
                >
                  {list.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
              ) : (
                <dd className="font-mono text-lg font-semibold">{(silent ? frequency : f.apron?.frequency) ?? '–'}</dd>
              )}
            </div>
            <Field label="TOBT" value={f.cdm?.tobt || '–'} />
            <Field label="TSAT" value={f.cdm?.tsat || '–'} />
            <Field label="CTOT" value={f.cdm?.ctot || '–'} title={f.cdm?.regulation} />
          </dl>
        )}

        {f && noSquawk(f.squawk) && (
          <p className="flex items-center gap-2 text-sm text-amber-300">
            <TriangleAlert className="size-4 shrink-0" /> No squawk assigned{f.squawk && ` (${f.squawk})`}.
          </p>
        )}
        {silent && !frequency && (
          <p className="flex items-center gap-2 text-sm text-red-300">
            <TriangleAlert className="size-4 shrink-0" /> No start-up frequency: {frequencies?.problem ?? 'CDMconfig.xml has none'}. Set
            ST-UP only (O) and give the frequency by voice.
          </p>
        )}
        {silent && f?.apron?.frequency && !apronFreq && list.length > 0 && (
          <p className="text-xs text-amber-300">
            {f.apron.frequency} is not a start-up frequency of the CDM plugin (CDMconfig.xml) – pick one it knows.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Writes to EuroScope: {silent ? `start-up through the CDM plugin, the VDGS shows ${frequency ?? '…'}` : 'ground state START UP'}.
          Set ST-UP only (O) writes the ground state alone{silent ? ', the VDGS then shows no frequency' : ''}.
        </p>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} className="gap-2">
            Cancel <Kbd>Esc</Kbd>
          </Button>
          <Button variant="outline" onClick={manual} className="gap-2" title="Only ST-UP in EuroScope, not through the CDM plugin">
            Set ST-UP only <Kbd>O</Kbd>
          </Button>
          <Button disabled={!canApprove} onClick={approve} className="gap-2 bg-emerald-600 text-white hover:bg-emerald-500">
            Approve start-up <Kbd className="bg-white/20 text-white">⏎</Kbd>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
