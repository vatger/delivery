import { Check, ChevronRight, CircleAlert, Loader2, MessageSquare } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { CdmPending } from '@/lib/cdm-pending';
import {
  awaitsStartup,
  deIceLabel,
  formatAltitude,
  minutesUntil,
  REASON_LABEL,
  type Row,
  type Section,
  SORT_KEYS,
  type Sort,
  type SortKey,
  STATUS_COLOR,
  STATUS_LABEL,
  sidOptions,
  textOnly,
  tobtSource,
} from '@/lib/flight-status';
import type { SidOption } from '@/lib/protocol';
import { cn } from '@/lib/utils';

/** Cells that can be focused with ←/→ and edited with Enter. */
export const COLUMNS = ['req', 'tobt', 'rwy', 'sid', 'cfl', 'sqk', 'gnd', 'rmk', 'note'] as const;
export type Column = (typeof COLUMNS)[number];

// One grid for header and rows so every column lines up. Narrower screens drop columns whose data the detail
// panel also shows: below 2048px ASRT, WTC (MID); below 1720px also CDM, Apron, DCL (COMPACT). The CTOT column
// is the viewer's choice (top bar) at every width, so each width has a template with and one without it.
const GRID_BASE = 'grid items-center gap-x-3 max-[2047px]:gap-x-2';
const GRID_CTOT = cn(
  GRID_BASE,
  'grid-cols-[4px_7.5rem_5rem_6.5rem_3.5rem_3.5rem_3.5rem_3.5rem_4.5rem_4.5rem_2rem_4rem_3.5rem_9rem_5.5rem_4.5rem_5.5rem_7rem_4.5rem_6rem_minmax(6rem,1fr)_8.5rem]',
  'max-[2047px]:grid-cols-[4px_6.5rem_5rem_6.5rem_3.5rem_3.5rem_3.5rem_4.5rem_4.5rem_4rem_3.5rem_8rem_5.5rem_4.5rem_5.5rem_6rem_4.5rem_6rem_minmax(0,1fr)_8.5rem]',
  'max-[1719px]:grid-cols-[4px_6.5rem_4.5rem_4.5rem_3.5rem_3.5rem_3.5rem_4rem_4rem_3.5rem_minmax(5rem,8rem)_5rem_4.5rem_5rem_minmax(0,6rem)_minmax(0,1fr)_8.5rem]',
);
const GRID_NO_CTOT = cn(
  GRID_BASE,
  'grid-cols-[4px_7.5rem_5rem_6.5rem_3.5rem_3.5rem_3.5rem_4.5rem_4.5rem_2rem_4rem_3.5rem_9rem_5.5rem_4.5rem_5.5rem_7rem_4.5rem_6rem_minmax(6rem,1fr)_8.5rem]',
  'max-[2047px]:grid-cols-[4px_6.5rem_5rem_6.5rem_3.5rem_3.5rem_4.5rem_4.5rem_4rem_3.5rem_8rem_5.5rem_4.5rem_5.5rem_6rem_4.5rem_6rem_minmax(0,1fr)_8.5rem]',
  'max-[1719px]:grid-cols-[4px_6.5rem_4.5rem_4.5rem_3.5rem_3.5rem_4rem_4rem_3.5rem_minmax(5rem,8rem)_5rem_4.5rem_5rem_minmax(0,6rem)_minmax(0,1fr)_8.5rem]',
);
const MID = 'max-[2047px]:hidden';
const COMPACT = 'max-[1719px]:hidden';

export interface RowState {
  pending?: string;
  error?: string;
}

export interface Editing {
  callsign: string;
  col: 'cfl' | 'sqk' | 'tobt' | 'rmk' | 'note';
  /** first typed character when editing started by typing */
  seed?: string;
}

interface Props {
  /** cleared, start-up not given yet */
  awaiting: Row[];
  open: Row[];
  cleared: Row[];
  showCleared: boolean;
  /** CTOT column shown (viewer's choice); hidden, a CTOT shows as a hint in Notes */
  showCtot: boolean;
  /** column sort per section, none = planned time */
  sorts: Partial<Record<Section, Sort>>;
  onSort(section: Section, key: SortKey): void;
  selected?: string;
  col?: Column;
  editing?: Editing;
  /** for the display options of a SID picked by hand */
  allSids: SidOption[];
  transAlt: number;
  now: Date;
  rowState: Record<string, RowState>;
  /** CDM functions still waiting for the CDM data: TOBT/TSAT or the network status show a spinner */
  cdmPending: Record<string, CdmPending>;
  onToggleCleared(): void;
  onFocusCell(callsign: string, col?: Column): void;
  onEditCell(row: Row, col: Column): void;
  /** returns an error message to keep the editor open */
  onCommit(row: Row, col: Editing['col'], value: string): string | undefined;
  onCancelEdit(): void;
  onClearance(row: Row): void;
  onStartup(row: Row): void;
}

export function FlightTable(props: Props) {
  const { awaiting, open, cleared, showCleared, showCtot, onToggleCleared, sorts, onSort } = props;
  const GRID = showCtot ? GRID_CTOT : GRID_NO_CTOT;
  const sortButtons = (section: Section) => <SortButtons sort={sorts[section]} onSort={(k) => onSort(section, k)} />;
  return (
    <div
      role="grid"
      aria-label="Departures"
      className="min-w-[118rem] font-mono text-sm max-[2047px]:min-w-[106rem] max-[1719px]:min-w-[71rem]"
    >
      <div
        role="row"
        className={cn(
          GRID,
          'sticky top-0 z-10 h-8 border-b bg-background/95 px-3 font-sans text-xs font-medium uppercase tracking-wide text-muted-foreground backdrop-blur',
        )}
      >
        <span />
        <span role="columnheader">Callsign</span>
        <span role="columnheader" title="vSID request: type + place in queue, minutes waiting">
          REQ
        </span>
        <span
          role="columnheader"
          title="Pilot's request from the vIFF VDGS: STUP = silent start-up request, CLR = start-up given with that frequency"
        >
          VDGS
        </span>
        <span role="columnheader" title="CDM TOBT, else the filed EOBT">
          TOBT
        </span>
        <span role="columnheader" title="CDM TSAT">
          TSAT
        </span>
        <span role="columnheader" className={MID} title="CDM ASRT – pilot reported ready">
          ASRT
        </span>
        <span role="columnheader" className={cn(!showCtot && 'hidden')} title="CTOT – slot from CDM/ECFMP (on/off in the top bar)">
          CTOT
        </span>
        <span role="columnheader" className={COMPACT} title="CDM network status (REA, COMPLY, FLS-CDM, ...)">
          CDM
        </span>
        <span role="columnheader">Type</span>
        <span role="columnheader" className={MID}>
          WTC
        </span>
        <span role="columnheader" title="Aerodrome of destination">
          ADES
        </span>
        <span role="columnheader">RWY</span>
        <span role="columnheader">SID</span>
        <span role="columnheader">CFL</span>
        <span role="columnheader">SQK</span>
        <span role="columnheader" title="Ground state (EuroScope / Ground Radar plugin)">
          GND
        </span>
        <span
          role="columnheader"
          className={COMPACT}
          title="Apron frequency the flight goes to, by its GRP stand (apron config on the admin page)"
        >
          Apron
        </span>
        <span role="columnheader" className={COMPACT} title="Datalink clearance (Hoppie DCL)">
          DCL
        </span>
        <span role="columnheader" title="Remarks: ES scratchpad, TopSky RMK (OP-TEXT2)">
          RMK
        </span>
        <span
          role="columnheader"
          title="Internal note (I) – only in Delivery, every Delivery controller sees it, not sent to ES; then hints"
        >
          Notes
        </span>
        <span role="columnheader" className="text-right">
          Action
        </span>
      </div>

      {awaiting.length > 0 && (
        <>
          <SectionHeader sort={sortButtons('awaiting')}>Cleared, awaiting start-up ({awaiting.length})</SectionHeader>
          {awaiting.map((row) => (
            <FlightRow key={row.flight.callsign} row={row} {...props} />
          ))}
        </>
      )}
      <SectionHeader sort={sortButtons('open')}>Clearance ({open.length})</SectionHeader>
      {open.map((row) => (
        <FlightRow key={row.flight.callsign} row={row} {...props} />
      ))}
      {open.length === 0 && <p className="px-6 py-6 font-sans text-muted-foreground">No departures waiting for clearance.</p>}

      <div className="flex h-9 items-center border-y bg-muted/30 pr-3 font-sans text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <button
          type="button"
          tabIndex={-1}
          onClick={onToggleCleared}
          className="flex h-full flex-1 items-center gap-2 px-3 text-left hover:bg-muted/50"
        >
          <ChevronRight className={cn('size-4 transition-transform', showCleared && 'rotate-90')} />
          Start-up given ({cleared.length})<Kbd className="ml-1">X</Kbd>
        </button>
        {showCleared && sortButtons('cleared')}
      </div>
      {showCleared && cleared.map((row) => <FlightRow key={row.flight.callsign} row={row} {...props} />)}
    </div>
  );
}

function SectionHeader({ children, sort }: { children: ReactNode; sort?: ReactNode }) {
  return (
    <div
      role="row"
      className="flex h-8 items-center justify-between border-b bg-muted/30 px-3 font-sans text-xs font-medium uppercase tracking-wide text-muted-foreground"
    >
      <span>{children}</span>
      {sort}
    </div>
  );
}

/** Sort chips of one section: first click ascending, second descending, third back to the planned time. */
function SortButtons({ sort, onSort }: { sort?: Sort; onSort(key: SortKey): void }) {
  return (
    <span className="flex items-center gap-1 normal-case tracking-normal">
      <span className="mr-1">sort</span>
      {SORT_KEYS.map((k) => {
        const active = sort?.key === k;
        return (
          <button
            key={k}
            type="button"
            tabIndex={-1}
            onClick={() => onSort(k)}
            aria-pressed={active}
            title={
              active
                ? sort.desc
                  ? 'descending – click for planned time'
                  : 'ascending – click for descending'
                : `sort by ${k.toUpperCase()}`
            }
            className={cn(
              'rounded px-1.5 py-0.5 font-mono uppercase hover:bg-muted',
              k === 'asrt' && !active && MID,
              active && 'bg-muted text-foreground ring-1 ring-border ring-inset',
            )}
          >
            {k}
            {active && (sort.desc ? ' ↓' : ' ↑')}
          </button>
        );
      })}
    </span>
  );
}

/**
 * TSAT relative to now: inside the start-up window (−5…+5 min) a green box that pulses in its last two minutes,
 * overdue red, far ahead muted.
 */
export function tsatColor(minutes: number | undefined): string {
  if (minutes === undefined) return 'text-muted-foreground';
  if (minutes < -5) return 'text-red-400';
  if (minutes <= 5)
    return cn(
      'rounded bg-emerald-500/20 px-1 font-semibold text-emerald-300 ring-1 ring-emerald-500/50 ring-inset',
      minutes <= -4 && 'motion-safe:animate-pulse',
    );
  if (minutes > 30) return 'text-muted-foreground';
  return 'text-foreground';
}

// Texts as the Ground Radar plugin shows them.
const GROUND_STATE_LABEL: Record<string, string> = {
  ONFREQ: 'ON FREQ',
  'DE-ICE': 'DEICE',
  'ST-UP': 'START UP',
  LINEUP: 'LINE UP',
  DEPA: 'TAKE OFF',
};
const GROUND_STATE_COLOR: Record<string, string> = {
  ONFREQ: 'text-sky-300',
  'DE-ICE': 'text-cyan-300',
  'ST-UP': 'text-emerald-300',
  PUSH: 'text-emerald-300',
  TAXI: 'text-foreground',
  LINEUP: 'text-foreground',
};

// DCL states as TopSky's List DCL item names them; VOICE/TIMEOUT mean the pilot was sent back to voice.
// Once the pilot answered, the column shows the answer as sent instead (WILCO, UNABLE, STANDBY, ...).
const DCL_LABEL: Record<string, string> = { RCD: 'RCD', SENT: 'SENT', DONE: 'DONE', VOICE: 'R/T', TIMEOUT: 'T/O' };
const DCL_COLOR: Record<string, string> = {
  RCD: 'font-semibold text-amber-300',
  SENT: 'text-sky-300',
  DONE: 'text-emerald-300',
  VOICE: 'text-muted-foreground',
  TIMEOUT: 'text-orange-300',
};

const WTC_COLOR: Record<string, string> = {
  L: 'text-sky-300',
  M: 'text-muted-foreground',
  H: 'text-orange-300',
  J: 'text-fuchsia-300',
};

/**
 * ES private message asking the pilot for a TOBT, as an ES command line. ES has no plugin call that sends a chat
 * message (the CDM plugin types it as keystrokes into the focused window, which would be this browser), so it is copied
 * for pasting into the ES command line.
 */
export const tobtRequestPm = (callsign: string) =>
  `.msg ${callsign} PLEASE SET YOUR TOBT (TARGET OFF-BLOCK TIME) ON https://vats.im/vdgs OR TELL ME WHEN YOU ARE READY`;

/** Inline loading mark next to a value that CDM (or CCAMS/TopSky for a squawk) has not delivered yet. */
function Spinner({ label = 'waiting for CDM' }: { label?: string }) {
  return <Loader2 aria-label={label} className="ml-1 inline size-3 animate-spin align-[-2px] text-muted-foreground" />;
}

function FlightRow({
  row,
  selected,
  col,
  editing,
  allSids,
  transAlt,
  now,
  rowState,
  cdmPending,
  showCtot,
  onFocusCell,
  onEditCell,
  onCommit,
  onCancelEdit,
  onClearance,
  onStartup,
}: { row: Row } & Props) {
  const ref = useRef<HTMLDivElement>(null);
  const { flight: f, status, best, current } = row;
  const isSelected = f.callsign === selected;
  const state = rowState[f.callsign];
  const cdmWait = cdmPending[f.callsign];
  const waitTobt = cdmWait?.kind === 'tobt';
  const waitRea = cdmWait?.kind === 'rea';
  const waitSqk = cdmWait?.kind === 'sqk';
  const color = STATUS_COLOR[status];
  const done = status === 'cleared' || status === 'vfr';
  // CDM times stay coloured until start-up is given, also for cleared flights
  const timesLive = !done || awaitsStartup(row);
  const editingHere = editing?.callsign === f.callsign ? editing : undefined;
  const deIce = deIceLabel(f.cdm);
  const [pmCopied, setPmCopied] = useState(false);
  const GRID = showCtot ? GRID_CTOT : GRID_NO_CTOT;

  useEffect(() => {
    if (isSelected) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [isSelected]);

  // Columns show what ES has once decided, otherwise the suggestion. Amber marks exactly what the clearance would change.
  const decided = status === 'ready' || status === 'cleared' || row.explicit;
  const shown = decided ? current : (best ?? current);
  const pending = !decided && !!best;
  const sidChanges = pending && current?.sid !== best.sid;
  const variant = sidOptions(f, allSids, shown);
  const sidMark = variant?.sidHighlight && 'underline decoration-2 underline-offset-4';
  const climbMark = variant?.clmbHighlight && 'underline decoration-2 underline-offset-4';
  const climbVia = variant?.climbVia && (
    <span className="mr-1 text-sky-300" title="Climb via SID">
      ●
    </span>
  );
  const rwyChanges = pending && current?.rwy !== best.rwy;
  const tobt = f.cdm?.tobt;
  const tobtIn = minutesUntil(tobt ?? f.eobt, now);
  const tsatIn = minutesUntil(f.cdm?.tsat, now);
  // TOBT passed and, with a TSAT, its start-up window (+5 min) passed too
  const tobtExpired = !!tobt && timesLive && tobtIn !== undefined && tobtIn < 0 && (tsatIn === undefined || tsatIn < -5);

  const cell = (c: Column, content: ReactNode, opts?: { disabled?: boolean; title?: string }) => (
    <Cell
      focused={isSelected && col === c}
      disabled={opts?.disabled}
      title={opts?.title}
      onClick={() => {
        onFocusCell(f.callsign, c);
        if (!opts?.disabled) onEditCell(row, c);
      }}
    >
      {content}
    </Cell>
  );

  return (
    <div
      ref={ref}
      role="row"
      aria-selected={isSelected}
      onClick={() => onFocusCell(f.callsign, undefined)}
      className={cn(
        GRID,
        'group relative h-10 cursor-default border-b border-border/50 px-3 transition-colors hover:bg-accent/40',
        isSelected && 'bg-accent/70 hover:bg-accent/70',
        isSelected && !col && 'outline outline-2 -outline-offset-2 outline-primary/70',
        done && !isSelected && 'text-muted-foreground',
        state?.error && 'bg-red-500/10',
      )}
    >
      <span role="img" className={cn('h-7 w-1 rounded-full', color.stripe)} aria-label={STATUS_LABEL[status]} />

      <span
        className={cn('font-semibold tracking-wide', !done && 'text-foreground')}
        title={f.airline && `${f.airline.telephony} – ${f.airline.name}`}
      >
        {f.callsign}
      </span>
      {cell('req', <RequestCell request={f.request} now={now} />, { title: 'vSID request (W)' })}
      <VdgsCell request={f.cdm?.request} unconfirmed={f.cdm?.requestUnconfirmed} />
      {/* TOBT from CDM; without CDM data the filed EOBT, dimmed */}
      {editingHere?.col === 'tobt' ? (
        <InlineEditor
          initial={tobt ?? ''}
          seeded={false}
          placeholder="HHMM"
          onCommit={(v) => onCommit(row, 'tobt', v)}
          onCancel={onCancelEdit}
        />
      ) : (
        <span className="flex min-w-0 items-center">
          {cell(
            'tobt',
            <span
              className={cn(
                !tobt
                  ? 'text-muted-foreground italic'
                  : tobtExpired
                    ? 'font-semibold text-red-400'
                    : f.cdm?.tobtSetBy
                      ? 'text-foreground'
                      : 'text-muted-foreground',
              )}
            >
              {tobt ?? (f.eobt || '–')}
              {waitTobt && <Spinner />}
            </span>,
            {
              title: waitTobt
                ? `${cdmWait.label} – waiting for CDM`
                : !tobt
                  ? 'EOBT (UTC) – no CDM data; Enter/B: set TOBT'
                  : `TOBT (UTC), ${tobtSource(f.cdm)}${tobtExpired ? ', expired' : ''} – T: TOBT now, Enter/B: edit`,
            },
          )}
          {/* nobody reported a TOBT: also when CDM took the EOBT */}
          {!f.cdm?.tobtSetBy && timesLive && status !== 'vfr' && (
            <button
              type="button"
              tabIndex={-1}
              aria-label="Copy TOBT request for the pilot"
              title={`Copy a private message asking for a TOBT – paste it into the ES command line: ${tobtRequestPm(f.callsign)}`}
              className="ml-0.5 shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={(e) => {
                e.stopPropagation();
                navigator.clipboard.writeText(tobtRequestPm(f.callsign)).then(() => {
                  setPmCopied(true);
                  setTimeout(() => setPmCopied(false), 1500);
                });
              }}
            >
              {pmCopied ? <Check className="size-3 text-emerald-300" /> : <MessageSquare className="size-3" />}
            </button>
          )}
        </span>
      )}
      <span
        className={cn('justify-self-start whitespace-nowrap', timesLive && tsatColor(tsatIn))}
        title={waitTobt ? 'TSAT (UTC) – waiting for CDM after the TOBT change' : 'TSAT (UTC), start-up window ±5 min'}
      >
        {f.cdm?.tsat ?? '–'}
        {waitTobt && <Spinner />}
      </span>
      {/* ASRT: the pilot called ready – highlighted while the flight is still waiting */}
      <span className={cn(MID, f.cdm?.asrt ? timesLive && 'font-semibold text-sky-300' : 'text-muted-foreground')} title="ASRT (UTC)">
        {f.cdm?.asrt ?? '–'}
      </span>
      <span
        className={cn(!showCtot && 'hidden', f.cdm?.ctot ? timesLive && 'font-semibold text-fuchsia-300' : 'text-muted-foreground')}
        title={f.cdm?.regulation ? `CTOT (UTC) – regulation ${f.cdm.regulation}` : 'CTOT (UTC)'}
      >
        {f.cdm?.ctot ?? '–'}
      </span>
      <span
        className={cn(
          'truncate text-xs',
          COMPACT,
          f.cdm?.status === 'REA' && timesLive ? 'font-semibold text-sky-300' : 'text-muted-foreground',
          f.cdm?.statusPending && 'italic opacity-50',
        )}
        title={
          waitRea
            ? `${cdmWait.label} – waiting for the CDM server`
            : f.cdm?.statusPending
              ? 'CDM network status – updating, the CDM server has not got the new TOBT yet'
              : 'CDM network status'
        }
      >
        {f.cdm?.statusPending ? `${f.cdm.status ?? ''}…` : (f.cdm?.status ?? '–')}
        {waitRea && <Spinner />}
      </span>
      <span>{f.acftType}</span>
      <span className={cn(MID, WTC_COLOR[f.wtc])}>{f.wtc}</span>
      <span title={f.destName}>{f.dest}</span>

      {cell('rwy', <span className={cn(rwyChanges && 'text-amber-300')}>{shown?.rwy ?? '–'}</span>, {
        disabled: status === 'vfr',
        title: 'Runway (R)',
      })}

      {cell(
        'sid',
        status === 'vfr' ? (
          '–'
        ) : status === 'nosid' ? (
          <NoSidReason row={row} />
        ) : (
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={cn('shrink-0', sidChanges && 'text-amber-300', sidMark)}>{shown?.sid ?? '–'}</span>
            {row.manual && <span className="rounded bg-sky-400/15 px-1 font-sans text-[10px] uppercase text-sky-300">manual</span>}
            <VfpcBadge vfpc={f.vfpc} />
          </span>
        ),
        { disabled: status === 'vfr', title: 'SID (S)' },
      )}

      {editingHere?.col === 'cfl' ? (
        <InlineEditor
          initial={editingHere.seed ?? String(f.clearedAlt || best?.initial || '')}
          seeded={editingHere.seed !== undefined}
          placeholder="5000 / FL70"
          onCommit={(v) => onCommit(row, 'cfl', v)}
          onCancel={onCancelEdit}
        />
      ) : (
        cell(
          'cfl',
          f.clearedAlt > 0 ? (
            <span>
              {climbVia}
              <span className={cn(climbMark)}>{formatAltitude(f.clearedAlt, transAlt)}</span>
            </span>
          ) : best ? (
            <span>
              {climbVia}
              <span className={cn('text-amber-300/80', climbMark)}>{formatAltitude(best.initial, transAlt)}</span>
            </span>
          ) : (
            '–'
          ),
          { disabled: status === 'vfr', title: variant?.climbVia ? 'Initial climb (A) – climb via SID' : 'Initial climb (A)' },
        )
      )}

      {editingHere?.col === 'sqk' ? (
        <InlineEditor
          initial={editingHere.seed ?? f.squawk}
          seeded={editingHere.seed !== undefined}
          placeholder="⏎ = new"
          onCommit={(v) => onCommit(row, 'sqk', v)}
          onCancel={onCancelEdit}
        />
      ) : (
        cell(
          'sqk',
          f.squawk ? (
            <>
              {f.squawk}
              {f.transponder !== undefined && f.transponder !== f.squawk && <span className="text-amber-300">!</span>}
              {waitSqk && <Spinner label="waiting for the new squawk" />}
            </>
          ) : (
            <span className="text-muted-foreground">····{waitSqk && <Spinner label="waiting for the new squawk" />}</span>
          ),
          {
            title:
              f.squawk && f.transponder !== undefined && f.transponder !== f.squawk
                ? `Squawk (Q) – pilot still squawks ${f.transponder}`
                : 'Squawk (Q)',
          },
        )
      )}

      {cell(
        'gnd',
        <span className={cn('truncate font-sans text-xs', GROUND_STATE_COLOR[f.groundState] ?? 'text-muted-foreground')}>
          {GROUND_STATE_LABEL[f.groundState] ?? (f.groundState || '–')}
        </span>,
        { title: 'Ground state (G)' },
      )}

      <span
        className={cn('flex min-w-0 gap-1.5 truncate text-xs', COMPACT)}
        title={
          f.apron
            ? `${f.apron.name} ${f.apron.frequency} – stand ${f.stand}`
            : f.stand
              ? `Stand ${f.stand}: no apron staffed for it (see Aprons), or none configured`
              : 'No stand: no position yet, or not on a known GRP stand'
        }
      >
        {f.apron && (
          <span className="text-foreground" style={{ color: f.apron.color }}>
            {f.apron.frequency}
          </span>
        )}
        <span className="font-sans text-muted-foreground">{f.stand ?? (f.apron ? '' : '–')}</span>
      </span>

      <span
        className={cn(
          'truncate font-sans text-xs',
          COMPACT,
          f.dcl ? DCL_COLOR[f.dcl.status] : 'text-muted-foreground',
          f.dcl?.answer?.startsWith('UNABLE') && 'font-semibold text-red-300',
        )}
        title={
          f.dcl
            ? `DCL ${f.dcl.status}${f.dcl.answer ? `, pilot: ${f.dcl.answer}` : ''}${f.dcl.remarks ? ` – ${f.dcl.remarks}` : ''}`
            : undefined
        }
      >
        {f.dcl ? (f.dcl.answer ?? DCL_LABEL[f.dcl.status]) : '–'}
        {f.dcl?.remarks && f.dcl.status === 'RCD' && '•'}
      </span>

      {editingHere?.col === 'rmk' ? (
        <InlineEditor
          initial={editingHere.seed ?? f.scratchpad ?? ''}
          seeded={editingHere.seed !== undefined}
          placeholder="remarks"
          onCommit={(v) => onCommit(row, 'rmk', v)}
          onCancel={onCancelEdit}
        />
      ) : (
        cell('rmk', <span className="truncate text-xs">{f.scratchpad || <span className="text-muted-foreground">–</span>}</span>, {
          title: f.scratchpad ? `RMK: ${f.scratchpad} (P)` : 'RMK – scratchpad (P)',
        })
      )}

      <span className="flex min-w-0 items-center gap-1.5 font-sans text-xs">
        {editingHere?.col === 'note' ? (
          <InlineEditor
            initial={editingHere.seed ?? f.note?.text ?? ''}
            seeded={editingHere.seed !== undefined}
            placeholder="internal note"
            onCommit={(v) => onCommit(row, 'note', v)}
            onCancel={onCancelEdit}
          />
        ) : (
          (f.note || (isSelected && col === 'note')) &&
          cell(
            'note',
            <span className="truncate text-amber-100">{f.note ? f.note.text : <span className="text-muted-foreground">note</span>}</span>,
            {
              title: f.note
                ? `Note by ${f.note.by} at ${new Date(f.note.at).toISOString().slice(11, 16)}Z: ${f.note.text} (I) – only in Delivery`
                : 'Internal note (I) – only in Delivery, not sent to ES',
            },
          )
        )}
        {state?.error ? (
          <span className="flex items-center gap-1 truncate text-red-300">
            <CircleAlert className="size-3.5 shrink-0" />
            {state.error}
          </span>
        ) : (
          <>
            {!f.rnav && status !== 'vfr' && <Hint className="bg-amber-400/15 text-amber-200">non-RNAV</Hint>}
            {best && !best.equipOk && <Hint className="bg-red-500/15 text-red-300">equipment</Hint>}
            {status === 'vfr' && <Hint className="bg-zinc-500/20 text-zinc-300">VFR</Hint>}
            {textOnly(f) && (
              <Hint
                className="bg-violet-500/20 text-violet-200"
                title="Text-only pilot (/T/): the clearance dialog offers the clearance as text to copy"
              >
                TEXT
              </Hint>
            )}
            {!showCtot && f.cdm?.ctot && (
              <Hint
                className="bg-fuchsia-500/15 text-fuchsia-300"
                title={f.cdm.regulation ? `CTOT – regulation ${f.cdm.regulation}` : 'CTOT'}
              >
                CTOT {f.cdm.ctot}
              </Hint>
            )}
            {deIce && (
              <Hint
                className={deIce === 'REQ' ? 'bg-amber-400/15 text-amber-200' : 'bg-cyan-500/15 text-cyan-300'}
                title={deIce === 'REQ' ? 'The pilot asks for de-icing (VDGS) – M: pick it in the CDM menu' : 'De-icing selected in CDM'}
              >
                DE-ICE {deIce}
              </Hint>
            )}
            {/* the DCL column is hidden in the compact layout: a waiting request or an UNABLE still shows here */}
            {f.dcl?.answer?.startsWith('UNABLE') ? (
              <Hint className="bg-red-500/15 text-red-300 min-[1720px]:hidden" title={`DCL: pilot ${f.dcl.answer}`}>
                DCL {f.dcl.answer}
              </Hint>
            ) : (
              f.dcl?.status === 'RCD' && (
                <Hint className="bg-amber-400/15 text-amber-200 min-[1720px]:hidden" title="DCL request waiting – C to answer">
                  DCL RCD
                </Hint>
              )
            )}
          </>
        )}
      </span>

      <span className="flex justify-end">
        {state?.pending ? (
          <span className="flex items-center gap-1.5 font-sans text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {state.pending}
          </span>
        ) : status === 'cleared' ? (
          <span className="flex items-center gap-2 font-sans text-xs text-emerald-400">
            <Check className="size-3.5" /> cleared
            {awaitsStartup(row) && (
              <Button
                size="sm"
                variant={isSelected ? 'default' : 'ghost'}
                tabIndex={-1}
                className={cn('h-7 gap-2 font-sans text-xs', !isSelected && 'text-muted-foreground')}
                onClick={(e) => {
                  e.stopPropagation();
                  onFocusCell(f.callsign, undefined);
                  onStartup(row);
                }}
              >
                Start-up {isSelected && !col && <Kbd className="h-4">⏎</Kbd>}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              tabIndex={-1}
              className={cn(
                'h-7 gap-2 font-sans text-xs text-muted-foreground hover:text-red-300',
                !isSelected && 'invisible group-hover:visible',
              )}
              onClick={(e) => {
                e.stopPropagation();
                onFocusCell(f.callsign, undefined);
                onClearance(row);
              }}
            >
              Revoke {!col && <Kbd className="h-4">{awaitsStartup(row) ? 'C' : '⏎'}</Kbd>}
            </Button>
          </span>
        ) : status === 'vfr' ? (
          <span className="font-sans text-xs text-zinc-400">VFR</span>
        ) : (
          <Button
            size="sm"
            variant={isSelected ? 'default' : 'ghost'}
            tabIndex={-1}
            className={cn('h-7 gap-2 font-sans', !isSelected && 'text-muted-foreground')}
            onClick={(e) => {
              e.stopPropagation();
              onFocusCell(f.callsign, undefined);
              if (status === 'nosid') onEditCell(row, 'sid');
              else onClearance(row);
            }}
          >
            {status === 'nosid' ? 'Pick SID' : 'Clearance'}
            {isSelected && !col && <Kbd className="h-4 bg-primary-foreground/15 text-primary-foreground">⏎</Kbd>}
          </Button>
        )}
      </span>
    </div>
  );
}

function Cell({
  focused,
  disabled,
  title,
  onClick,
  children,
}: {
  focused: boolean;
  disabled?: boolean;
  title?: string;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        '-mx-1.5 flex h-8 min-w-0 items-center rounded px-1.5 text-left',
        !disabled && 'hover:bg-accent',
        focused && 'bg-primary/10 outline outline-2 outline-primary',
      )}
    >
      {children}
    </button>
  );
}

/** Edits a value in place: Enter commits, Esc or leaving the field cancels. */
function InlineEditor({
  initial,
  seeded,
  placeholder,
  onCommit,
  onCancel,
}: {
  initial: string;
  /** started by typing: keep the cursor after that character instead of selecting all */
  seeded: boolean;
  placeholder: string;
  onCommit(value: string): string | undefined;
  onCancel(): void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string>();

  return (
    <Tooltip open={!!error}>
      <TooltipTrigger asChild>
        <input
          autoFocus
          value={value}
          placeholder={placeholder}
          aria-invalid={!!error}
          onFocus={(e) => (seeded ? undefined : e.currentTarget.select())}
          onChange={(e) => {
            setValue(e.target.value);
            setError(undefined);
          }}
          onBlur={onCancel}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') onCancel();
            if (e.key === 'Enter' && !e.repeat) setError(onCommit(value));
          }}
          className="-mx-1.5 h-8 w-full min-w-0 rounded bg-background px-1.5 outline outline-2 outline-primary aria-invalid:outline-red-500"
        />
      </TooltipTrigger>
      <TooltipContent side="bottom" className="bg-red-600 text-white">
        {error}
      </TooltipContent>
    </Tooltip>
  );
}

/** vSID's Request + Request Timer tag items; the timer turns amber after 2 and red after 5 minutes (vSID defaults). */
function RequestCell({ request, now }: { request?: { label: string; type: string; since: number }; now: Date }) {
  if (!request) return <span className="text-muted-foreground">–</span>;
  const minutes = Math.max(0, Math.floor((now.getTime() / 1000 - request.since) / 60));
  const at = new Date(request.since * 1000).toISOString().slice(11, 16).replace(':', '');
  return (
    <span title={`vSID request: ${request.type}, since ${at}`} className="whitespace-nowrap">
      {request.label}{' '}
      <span className={cn(minutes >= 5 ? 'text-red-400' : minutes >= 2 ? 'text-amber-300' : 'text-muted-foreground')}>{minutes}m</span>
    </span>
  );
}

/** The pilot's request from the vIFF VDGS: STUP waits for start-up (red: given here, CDM did not pass it on), CLR-<freq> was given. */
function VdgsCell({ request, unconfirmed }: { request?: string; unconfirmed?: boolean }) {
  if (request === 'STUP')
    return (
      <Hint
        className={unconfirmed ? 'w-fit bg-red-500/20 text-red-300' : 'w-fit bg-amber-500/20 text-amber-300'}
        title={
          unconfirmed
            ? 'Start-up given here, but the CDM plugin did not pass it on (not your airport in CDM, CDM server off, or request not seen yet): give it again, or set ST-UP only (O in the start-up dialog)'
            : 'Silent start-up request from the VDGS: give start-up (U) to send the pilot the frequency'
        }
      >
        STUP
      </Hint>
    );
  if (request?.startsWith('CLR-'))
    return (
      <span className="text-muted-foreground" title="Start-up given on the VDGS with this frequency">
        CLR {request.slice(4)}
      </span>
    );
  return <span className="text-muted-foreground">–</span>;
}

function Hint({ className, title, children }: { className?: string; title?: string; children: ReactNode }) {
  return (
    <span title={title} className={cn('rounded px-1.5 py-0.5 font-medium whitespace-nowrap', className)}>
      {children}
    </span>
  );
}

/** Failed VFPC check of the ES SID; amber when only a forbidden level fails, like the VFPC tag item. */
function VfpcBadge({ vfpc }: { vfpc: Row['flight']['vfpc'] }) {
  if (!vfpc?.fails.length) return null;
  const onlyLevel = vfpc.fails.every((c) => c === 'FLR');
  return (
    <span
      title={`VFPC: ${vfpc.reasons.join('; ')}`}
      className={cn(
        'min-w-0 truncate rounded px-1 font-sans text-[10px] uppercase',
        onlyLevel ? 'bg-amber-400/15 text-amber-300' : 'bg-red-500/20 text-red-300',
      )}
    >
      {vfpc.fails.join(' ')}
    </span>
  );
}

/** Why no SID fits; the most frequent reason other than inactive runways is the most telling. */
function NoSidReason({ row }: { row: Row }) {
  const counts = new Map<string, number>();
  for (const r of row.flight.suggestion.rejected) for (const reason of r.reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const reasons = [...counts].sort((a, b) => b[1] - a[1]).map(([r]) => REASON_LABEL[r] ?? r);
  const top = reasons.filter((r) => r !== REASON_LABEL.rwy)[0] ?? reasons[0] ?? 'unknown SID';
  return <span className="truncate font-sans text-xs text-red-300">{top}</span>;
}
