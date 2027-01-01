import { Check, Copy, TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { tsatColor } from '@/components/flight-table';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { awaitsStartup, formatAltitude, minutesUntil, noSquawk, type Row, sidOptions, textOnly, tobtSource } from '@/lib/flight-status';
import type { SidOption } from '@/lib/protocol';
import { cn } from '@/lib/utils';

interface Props {
  row?: Row;
  /** for climb via SID of a SID picked by hand */
  allSids: SidOption[];
  transAlt: number;
  /** current DEP ATIS letter from the VATSIM feed; the DCL goes out with it */
  atis?: string;
  now: Date;
  onClose(): void;
  /** startup: also approve start-up (ground state ST-UP); dcl: answer the pilot's datalink request, remarks fill <rmk> */
  onConfirm(row: Row, startup: boolean, dcl: boolean, remarks?: string): void;
  /** datalink request answered with "revert to voice" */
  onRejectDcl(row: Row): void;
  /** started-up flight: take back only the start-up, the clearance stays */
  onRevokeStartup(row: Row): void;
  /** sets (or with "" removes) the CDM TOBT; returns an error message to keep the field open */
  onTobt(row: Row, value: string): string | undefined;
}

/**
 * Last look before the clearance goes out (or, on a cleared flight, before it is revoked).
 * Enter confirms (held-down Enter from the list is ignored), U toggles start-up, Esc goes back.
 * With an open DCL request, Enter sends the clearance by datalink and V sends the pilot back to voice.
 * On a started-up flight Enter takes back only the start-up and C revokes the clearance (and the start-up).
 * B edits the TOBT in place (Enter sets it, Esc leaves the field).
 */
export function ClearanceDialog({ row, allSids, transAlt, atis, now, onClose, onConfirm, onRejectDcl, onRevokeStartup, onTobt }: Props) {
  const content = useRef<HTMLDivElement>(null);
  const f = row?.flight;
  const revoke = row?.status === 'cleared';
  // same as the backend: only a start-up that is not pushing yet can be taken back
  const startedUp = revoke && row?.flight.groundState === 'ST-UP';
  // offered while the flight has not started up yet; the backend decides the default
  const startupOffered = !revoke && !!f?.startup;
  const [startup, setStartup] = useState(false);
  // the row follows every update while the dialog is open: the default only counts when it opens
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per flight the dialog opens for
  useEffect(() => setStartup(!!row?.flight.startup?.approved), [row?.flight.callsign]);
  /** TOBT being edited (B), undefined = not editing */
  const [tobtEdit, setTobtEdit] = useState<string>();
  const [tobtError, setTobtError] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: closed again for every flight the dialog opens for
  useEffect(() => setTobtEdit(undefined), [row?.flight.callsign]);
  // green as in the list, until start-up is given
  const tsatIn = minutesUntil(f?.cdm?.tsat, now);
  const tsatOpen = !!row && (!revoke || awaitsStartup(row)) && tsatIn !== undefined && Math.abs(tsatIn) <= 5;
  const dcl = !revoke && f?.dcl?.status === 'RCD' ? f.dcl : undefined;
  // free text for <rmk> of the PDC text; same rules as the backend (printable ASCII, 100 characters)
  const [remarks, setRemarks] = useState('');
  // biome-ignore lint/correctness/useExhaustiveDependencies: empty again for every flight the dialog opens for
  useEffect(() => setRemarks(''), [row?.flight.callsign]);
  const remarksError = /^[\x20-\x7E]*$/.test(remarks) ? undefined : 'letters, digits and punctuation only (no umlauts)';
  const confirm = () => row && !remarksError && onConfirm(row, startupOffered && startup, !!dcl, remarks.trim().toUpperCase() || undefined);
  // ES' SID/runway is what the preview was built with; it only matches once the plan is written
  const preview =
    dcl?.preview && row?.plan && row.current?.sid === row.plan.sid && row.current?.rwy === row.plan.rwy
      ? startupOffered && startup
        ? dcl.preview.startup
        : dcl.preview.noStartup
      : undefined;
  // A cleared flight shows what ES has; an open one what the clearance will contain.
  const plan = revoke && row?.current ? { ...row.current, initial: f!.clearedAlt } : row?.plan;
  const canConfirm = !!row && (revoke || !!plan) && !remarksError;
  // text-only pilots get the clearance pasted into the ES chat
  const textClearance =
    !revoke && f && textOnly(f) && plan
      ? `${[
          `${f.callsign} cleared to ${f.dest} via ${plan.sid} departure`,
          `runway ${plan.rwy}`,
          plan.initial > 0 && `climb ${formatAltitude(plan.initial, transAlt)}`,
          !noSquawk(f.squawk) && `squawk ${f.squawk}`,
          atis && `information ${atis} is current`,
        ]
          .filter(Boolean)
          .join(', ')}.`
      : undefined;
  const [copied, setCopied] = useState<string>();

  const changes: string[] = [];
  const warnings: string[] = [];
  if (row && plan && !revoke) {
    if (row.current?.sid !== plan.sid || row.current?.rwy !== plan.rwy || !row.explicit) changes.push(`route → ${plan.sid}/${plan.rwy}`);
    if (f && f.clearedAlt !== plan.initial) changes.push(`cleared altitude → ${formatAltitude(plan.initial, transAlt)}`);
    if (dcl) changes.push('DCL to the pilot; after WILCO the clearance flag');
    else changes.push('clearance flag');
    if (startupOffered && startup) changes.push('ground state START UP');
    if (f && noSquawk(f.squawk)) warnings.push(`No squawk assigned${f.squawk && ` (${f.squawk})`}.`);
    if (row.best && (row.best.sid !== plan.sid || row.best.rwy !== plan.rwy))
      warnings.push(`Differs from the suggestion ${row.best.sid}/${row.best.rwy}.`);
    const candidate = f?.suggestion.candidates.find((c) => c.sid === plan.sid && c.rwy === plan.rwy);
    if (candidate && !candidate.equipOk) warnings.push('SID does not fit the aircraft equipment.');
    // VFPC checked the SID ES has; a SID this clearance replaces is checked anew once written
    if (f?.vfpc?.fails.length && f.sid.toUpperCase() === plan.sid)
      warnings.push(`VFPC ${f.vfpc.fails.join(' ')}: ${f.vfpc.reasons.join('; ')}.`);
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
        onEscapeKeyDown={(e) => {
          if (tobtEdit === undefined) return;
          e.preventDefault();
          setTobtEdit(undefined);
          content.current?.focus();
        }}
        onKeyDown={(e) => {
          // typing remarks: only Enter (send) is a shortcut there
          if (e.target instanceof HTMLInputElement && e.key !== 'Enter') return;
          if (e.key.toLowerCase() === 'b' && !revoke && row) {
            e.preventDefault();
            setTobtError(undefined);
            setTobtEdit(f?.cdm?.tobt ?? '');
            return;
          }
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            if (e.repeat) return;
            if (startedUp && row) onRevokeStartup(row);
            else if (canConfirm) confirm();
          } else if (e.key.toLowerCase() === 'c' && startedUp) {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) confirm();
          } else if (e.key.toLowerCase() === 'u' && startupOffered) {
            e.preventDefault();
            setStartup((v) => !v);
          } else if (e.key.toLowerCase() === 'v' && dcl && row) {
            e.preventDefault();
            onRejectDcl(row);
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="font-mono text-xl tracking-wide">
            {f?.callsign}
            {revoke && (
              <span className="ml-3 font-sans text-base font-medium text-red-300">
                {startedUp ? 'revoke start-up?' : 'revoke clearance?'}
              </span>
            )}
          </DialogTitle>
          <DialogDescription>
            {startedUp
              ? 'Revoke start-up: the flight keeps its clearance and waits for start-up again. Revoke clearance: back to the open list.'
              : revoke
                ? 'The flight goes back to the open list.'
                : 'Check the clearance, then confirm.'}
          </DialogDescription>
        </DialogHeader>

        {f && plan ? (
          <dl className={cn('grid grid-cols-3 gap-x-6 gap-y-3 rounded-lg border bg-muted/30 p-4', revoke && 'opacity-70')}>
            <Field label="ADES" value={f.dest} sub={f.destName} />
            <Field label="SID" value={plan.sid} />
            <Field label="Runway" value={plan.rwy} />
            <Field
              label="Initial climb"
              title={sidOptions(f, allSids, plan)?.climbVia ? 'Climb via SID' : undefined}
              value={
                <>
                  {sidOptions(f, allSids, plan)?.climbVia && <span className="mr-1 text-sky-300">●</span>}
                  {plan.initial > 0 ? formatAltitude(plan.initial, transAlt) : '–'}
                </>
              }
            />
            <Field label="Squawk" value={f.squawk || '––––'} warn={noSquawk(f.squawk)} />
            {tobtEdit !== undefined && row ? (
              <div>
                <dt className="text-xs text-muted-foreground">TOBT (HHMM, empty removes)</dt>
                <input
                  autoFocus
                  aria-label="TOBT"
                  aria-invalid={!!tobtError}
                  title={tobtError}
                  className="mt-0.5 w-24 rounded-md border bg-transparent px-2 py-0.5 font-mono text-lg font-semibold focus:outline-none focus:ring-2 focus:ring-ring aria-invalid:border-red-400"
                  value={tobtEdit}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => {
                    setTobtEdit(e.target.value);
                    setTobtError(undefined);
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.repeat) return;
                    const error = onTobt(row, tobtEdit);
                    setTobtError(error);
                    if (!error) {
                      setTobtEdit(undefined);
                      content.current?.focus();
                    }
                  }}
                />
                {tobtError && <p className="text-xs text-red-300">{tobtError}</p>}
              </div>
            ) : (
              <Field
                label="TOBT"
                value={f.cdm?.tobt || 'not set'}
                warn={!f.cdm?.tobt}
                sub={!revoke ? (f.cdm?.tobt ? `${tobtSource(f.cdm)} · B: change` : `EOBT ${f.eobt || '–'} · B: set`) : undefined}
              />
            )}
            {f.cdm?.tsat ? (
              <Field label="TSAT" value={<span className={cn(tsatOpen && tsatColor(tsatIn))}>{f.cdm.tsat}</span>} />
            ) : (
              <Field label="EOBT" value={f.eobt || '–'} />
            )}
            {f.cdm?.ctot && <Field label="CTOT" value={f.cdm.ctot} title={f.cdm.regulation} sub={f.cdm.regulation} />}
            <Field
              label="Stand"
              value={f.stand ?? '–'}
              title={f.stand ? undefined : 'No stand known (no position, or not on a GRP stand)'}
            />
            <Field
              label={f.apron ? `Next: ${f.apron.name}` : 'Next frequency'}
              value={f.apron?.frequency ?? '–'}
              title={f.apron ? undefined : 'No apron staffed for this stand (see Aprons), or none configured, or no stand known'}
            />
          </dl>
        ) : (
          !revoke && <p className="text-sm text-red-300">No SID for this flight yet – pick one first (S).</p>
        )}

        {dcl && (
          <div className="space-y-2 rounded-lg border border-amber-400/40 bg-amber-400/5 p-3 text-sm">
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span className="font-semibold text-amber-300">DCL request</span>
              <span className="text-muted-foreground">
                received {dcl.receivedAt.slice(11, 13)}
                {dcl.receivedAt.slice(14, 16)}
              </span>
              {dcl.atis && (
                <span
                  className={cn(atis && dcl.atis !== atis && 'font-semibold text-red-300')}
                  title={atis && dcl.atis !== atis ? `Pilot has ATIS ${dcl.atis}, current is ${atis} – the DCL says ${atis}` : undefined}
                >
                  ATIS {dcl.atis}
                  {atis && dcl.atis !== atis && ` → ${atis}`}
                </span>
              )}
              {dcl.stand && <span>Stand {dcl.stand}</span>}
            </div>
            {dcl.remarks && <p className="text-amber-200">“{dcl.remarks}”</p>}
            <p className="font-mono text-xs leading-relaxed text-muted-foreground">
              {preview ?? 'The clearance text is built with the route when it is sent.'}
            </p>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              Remarks for the pilot (&lt;rmk&gt; of the PDC text, not in the preview)
              <input
                className={cn(
                  'rounded-md border bg-transparent px-2 py-1 font-mono text-sm uppercase text-foreground focus:outline-none focus:ring-2 focus:ring-ring',
                  remarksError && 'border-red-400',
                )}
                aria-label="Remarks for the pilot"
                maxLength={100}
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                aria-invalid={!!remarksError}
              />
              {remarksError && <span className="text-red-300">{remarksError}</span>}
            </label>
          </div>
        )}

        {startupOffered && (
          <label className="flex items-center gap-3 rounded-lg border p-3 text-sm">
            <Switch checked={startup} onCheckedChange={setStartup} />
            <span className={startup ? 'font-medium text-emerald-300' : 'text-muted-foreground'}>
              {startup ? 'Start-up approved' : 'Start-up not approved'}
            </span>
            <span className="text-xs text-muted-foreground">
              default: {f!.startup!.approved ? 'approved' : 'hold'} ({f!.startup!.reason})
            </span>
            <Kbd className="ml-auto">U</Kbd>
          </label>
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
          Writes to EuroScope:{' '}
          {revoke
            ? startedUp
              ? 'revoke start-up: ground state NO STATE; revoke clearance: also the clearance flag off (route, altitude and squawk stay)'
              : 'clearance flag off (route, altitude and squawk stay)'
            : changes.join(', ')}
          .
        </p>

        <DialogFooter>
          {textClearance && (
            <Button
              variant="outline"
              size="icon"
              className="mr-auto"
              aria-label="Copy text clearance"
              title={`Text only pilot – copy: ${textClearance}`}
              onClick={() => navigator.clipboard.writeText(textClearance).then(() => setCopied(textClearance))}
            >
              {copied === textClearance ? <Check className="text-emerald-300" /> : <Copy />}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} className="gap-2">
            Cancel <Kbd>Esc</Kbd>
          </Button>
          {dcl && (
            <Button
              variant="outline"
              onClick={() => row && onRejectDcl(row)}
              className="gap-2"
              title="Reject the datalink request: revert to voice"
            >
              Voice (R/T) <Kbd>V</Kbd>
            </Button>
          )}
          {startedUp && (
            <Button variant="outline" disabled={!canConfirm} onClick={confirm} className="gap-2 border-red-600/60 text-red-300">
              Revoke clearance <Kbd>C</Kbd>
            </Button>
          )}
          <Button
            disabled={!canConfirm}
            onClick={() => (startedUp && row ? onRevokeStartup(row) : confirm())}
            className={cn(
              'gap-2 text-white',
              startedUp
                ? 'bg-amber-600 hover:bg-amber-500'
                : revoke
                  ? 'bg-red-600 hover:bg-red-500'
                  : 'bg-emerald-600 hover:bg-emerald-500',
            )}
          >
            {startedUp ? 'Revoke start-up' : revoke ? 'Revoke clearance' : dcl ? 'Send DCL' : 'Confirm clearance'}{' '}
            <Kbd className="bg-white/20 text-white">⏎</Kbd>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function Field({
  label,
  value,
  warn,
  title,
  sub,
}: {
  label: string;
  value: ReactNode;
  warn?: boolean;
  title?: string;
  /** small second line under the value */
  sub?: string;
}) {
  return (
    <div title={title} className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={warn ? 'font-mono text-lg text-amber-300' : 'font-mono text-lg font-semibold'}>{value}</dd>
      {sub && <dd className="truncate text-xs text-muted-foreground">{sub}</dd>}
    </div>
  );
}
