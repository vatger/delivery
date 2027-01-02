import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { CdmMenu } from '@/components/cdm-menu';
import { ClearanceDialog } from '@/components/clearance-dialog';
import { DetailPanel } from '@/components/detail-panel';
import { FlightPlanDialog } from '@/components/flight-plan-dialog';
import { COLUMNS, type Column, type Editing, FlightTable, type RowState } from '@/components/flight-table';
import { GroundMenu } from '@/components/ground-menu';
import { HelpDialog } from '@/components/help-dialog';
import { JumpDialog } from '@/components/jump-dialog';
import { PluginDialog } from '@/components/plugin-dialog';
import { RequestMenu } from '@/components/request-menu';
import { SHORTCUTS } from '@/components/shortcuts';
import { RwyPicker, SidPicker } from '@/components/sid-picker';
import { StartupDialog } from '@/components/startup-dialog';
import { TokenDialog } from '@/components/token-dialog';
import { TopBar } from '@/components/top-bar';
import { Kbd } from '@/components/ui/kbd';
import { useAirport } from '@/hooks/use-airport';
import type { User } from '@/lib/auth';
import { type CdmPending, cdmPendingState, hhmm } from '@/lib/cdm-pending';
import { playChime } from '@/lib/chime';
import {
  awaitsStartup,
  formatAltitude,
  parseAltitude,
  type Row,
  type Section,
  type Sort,
  type SortKey,
  splitRows,
  toRow,
} from '@/lib/flight-status';
import { type CdmAction, depAtis, type UiRequest } from '@/lib/protocol';
import { cn } from '@/lib/utils';

// ?airport=EDDK shows that airport; without it the list follows the airport of the user's own plugin
const airport = new URLSearchParams(location.search).get('airport')?.toUpperCase() || undefined;
const ERROR_VISIBLE_MS = 6000;
const SHOW_CLEARED_KEY = 'delivery.showCleared';

const DCL_SOUND_KEY = 'delivery.dclSound';
const SHOW_CTOT_KEY = 'delivery.showCtot';
const SORT_KEY = 'delivery.sort';

function loadSorts(): Partial<Record<Section, Sort>> {
  try {
    return JSON.parse(localStorage.getItem(SORT_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function loadShowCleared() {
  try {
    return localStorage.getItem(SHOW_CLEARED_KEY) === '1';
  } catch {
    return false;
  }
}

function loadDclSound() {
  try {
    return localStorage.getItem(DCL_SOUND_KEY) !== '0';
  } catch {
    return true;
  }
}

/** Ticks at every full minute so EOBT order and TSAT/TOBT colouring change exactly when the minute does. */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const tick = () => {
      setNow(new Date());
      t = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    };
    t = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    return () => clearTimeout(t);
  }, []);
  return now;
}

interface Props {
  /** missing in the tutorial: nothing there may touch the account or its plugin token */
  user?: User;
  onUserChanged?(): void;
  /** where state and answers come from; the tutorial passes its simulation */
  useSource?: typeof useAirport;
}

export default function App({ user, onUserChanged, useSource = useAirport }: Props) {
  const { state, noAirport, connected, request } = useSource(airport);
  useEffect(() => {
    document.title = `Delivery ${state?.airport ?? ''}`.trim();
  }, [state?.airport]);
  const now = useNow();
  const transAlt = state?.airportInfo.transAlt ?? 0;
  const allRows = useMemo(() => (state?.flights ?? []).map(toRow), [state]);
  const [sorts, setSorts] = useState(loadSorts);
  /** a click on the sorted column reverses it, a third click goes back to the planned time */
  const sortBy = useCallback((section: Section, key: SortKey) => {
    setSorts((prev) => {
      const cur = prev[section];
      const next = { ...prev, [section]: cur?.key !== key ? { key, desc: false } : cur.desc ? undefined : { key, desc: true } };
      try {
        localStorage.setItem(SORT_KEY, JSON.stringify(next));
      } catch {
        // private mode: the sort just is not kept
      }
      return next;
    });
  }, []);
  const { awaiting, open, cleared } = useMemo(() => splitRows(allRows, now, sorts), [allRows, now, sorts]);

  const [showCleared, setShowCleared] = useState(loadShowCleared);
  const visible = useMemo(() => [...awaiting, ...open, ...(showCleared ? cleared : [])], [awaiting, open, cleared, showCleared]);

  // Selection and focused field also live in refs: key repeat and fast typing outrun React renders,
  // so the key handler must see each change immediately, not on the next render.
  const [selected, setSelectedState] = useState<string>();
  const [col, setColState] = useState<Column>();
  const selectedRef = useRef<string>(undefined);
  const colRef = useRef<Column>(undefined);
  const setSelected = useCallback((cs: string | undefined) => {
    selectedRef.current = cs;
    setSelectedState(cs);
  }, []);
  const setCol = useCallback((c: Column | undefined) => {
    colRef.current = c;
    setColState(c);
  }, []);
  const [editing, setEditing] = useState<Editing>();
  const [rowState, setRowState] = useState<Record<string, RowState>>({});
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  /** CDM functions we started and still wait to see in the data (TOBT, REA) */
  const [cdmPending, setCdmPending] = useState<Record<string, CdmPending>>({});

  const [rwyPicker, setRwyPicker] = useState<Row>();
  const [sidPicker, setSidPicker] = useState<{ row: Row; rwy: string }>();
  const [clearance, setClearance] = useState<Row>();
  const [help, setHelp] = useState(false);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [cdmMenu, setCdmMenu] = useState<Row>();
  const [groundMenu, setGroundMenu] = useState<Row>();
  const [requestMenu, setRequestMenu] = useState<Row>();
  const [pluginHelp, setPluginHelp] = useState(false);
  const [jump, setJump] = useState(false);
  const [flightPlan, setFlightPlan] = useState<Row>();
  const [startupRow, setStartupRow] = useState<Row>();
  const dialogOpen =
    !!rwyPicker ||
    !!sidPicker ||
    !!clearance ||
    !!startupRow ||
    help ||
    jump ||
    tokenOpen ||
    !!cdmMenu ||
    !!groundMenu ||
    !!requestMenu ||
    pluginHelp ||
    !!flightPlan;

  // Keep a valid selection: first visible flight when nothing (or a vanished/hidden flight) is selected.
  useEffect(() => {
    if (visible.length && !visible.some((r) => r.flight.callsign === selected)) setSelected(visible[0].flight.callsign);
  }, [visible, selected, setSelected]);
  const current = visible.find((r) => r.flight.callsign === selected);

  const [dclSound, setDclSoundState] = useState(loadDclSound);
  const setDclSound = useCallback((v: boolean) => {
    setDclSoundState(v);
    try {
      localStorage.setItem(DCL_SOUND_KEY, v ? '1' : '0');
    } catch {
      /* per-viewer convenience only */
    }
  }, []);

  const [showCtot, setShowCtotState] = useState(() => {
    try {
      return localStorage.getItem(SHOW_CTOT_KEY) !== '0';
    } catch {
      return true;
    }
  });
  const setShowCtot = useCallback((v: boolean) => {
    setShowCtotState(v);
    try {
      localStorage.setItem(SHOW_CTOT_KEY, v ? '1' : '0');
    } catch {
      /* per-viewer convenience only */
    }
  }, []);

  // Chime once per update that brings a new DCL or silent start-up request (VDGS); those open on page load stay silent.
  const knownDcl = useRef<Set<string>>(undefined);
  const dclSoundRef = useRef(dclSound);
  dclSoundRef.current = dclSound;
  useEffect(() => {
    if (!state) return;
    const keys = new Set(
      state.flights.flatMap((f) => [
        ...(f.dcl?.status === 'RCD' ? [`${f.callsign}|${f.dcl.receivedAt}`] : []),
        ...(f.cdm?.request === 'STUP' ? [`${f.callsign}|STUP`] : []),
      ]),
    );
    const known = knownDcl.current;
    knownDcl.current = keys;
    if (known && dclSoundRef.current && [...keys].some((k) => !known.has(k))) playChime();
  }, [state]);

  const toggleCleared = useCallback(() => {
    setShowCleared((v) => {
      try {
        localStorage.setItem(SHOW_CLEARED_KEY, v ? '0' : '1');
      } catch {
        /* per-viewer convenience only */
      }
      return !v;
    });
  }, []);

  /** Read-only (observer, another controller, wrong plugin): say why instead of opening an editor or sending. */
  const readOnly = state?.readOnly ?? undefined;
  const blocked = useCallback(() => {
    if (readOnly) setMessage({ text: `${readOnly} – nothing can be changed`, error: true });
    return !!readOnly;
  }, [readOnly]);

  /** Sends one request for a flight, shows progress in its row and the outcome in the footer. */
  const run = useCallback(
    async (callsign: string, label: string, req: UiRequest) => {
      if (blocked()) return false;
      setRowState((s) => ({ ...s, [callsign]: { pending: label } }));
      const r = await request(req);
      setRowState((s) => ({ ...s, [callsign]: r.ok ? {} : { error: r.error ?? 'failed' } }));
      setMessage({ text: r.ok ? `${callsign}: ${label} ✓` : `${callsign}: ${label} failed – ${r.error}`, error: !r.ok });
      if (!r.ok) setTimeout(() => setRowState((s) => (s[callsign]?.error ? { ...s, [callsign]: {} } : s)), ERROR_VISIBLE_MS);
      return r.ok;
    },
    [request, blocked],
  );

  /** A CDM function; TOBT and REA stay marked as loading until the CDM data shows them (CDM itself does not answer). */
  const runCdm = useCallback(
    async (cs: string, label: string, action: CdmAction, time?: string) => {
      const ok = await run(cs, label, { type: 'cdm', callsign: cs, action, time });
      const target = { setTobt: time ?? '', readyTobt: hhmm(new Date()), setRea: 'REA', removeRea: '' }[action as string];
      if (ok && target !== undefined)
        setCdmPending((p) => ({ ...p, [cs]: { kind: action.endsWith('Rea') ? 'rea' : 'tobt', target, label, since: Date.now() } }));
    },
    [run],
  );

  // settles the CDM functions above: on every update, and every second for the timeout
  useEffect(() => {
    const callsigns = Object.keys(cdmPending);
    if (!callsigns.length) return;
    const settle = () => {
      const next = { ...cdmPending };
      for (const cs of callsigns) {
        const f = state?.flights.find((x) => x.callsign === cs);
        const result = f ? cdmPendingState(cdmPending[cs], f.cdm, Date.now(), f.squawk) : 'done';
        if (result === 'waiting') continue;
        delete next[cs];
        if (!f) continue;
        const { label, kind } = cdmPending[cs];
        setMessage(
          kind === 'sqk'
            ? result === 'done'
              ? { text: `${cs}: squawk ${f.squawk} ✓`, error: false }
              : { text: `${cs}: ${label} – no code from CCAMS/TopSky after 30 s`, error: true }
            : result === 'done'
              ? { text: `${cs}: ${label} – CDM updated ✓`, error: false }
              : { text: `${cs}: ${label} – no change from CDM after 30 s (flight selected in ES? your CDM position?)`, error: true },
        );
      }
      if (Object.keys(next).length !== callsigns.length) setCdmPending(next);
    };
    settle();
    const t = setInterval(settle, 1000);
    return () => clearInterval(t);
  }, [cdmPending, state]);

  const assign = useCallback(
    (row: Row, sid: string, rwy: string, initial: number) =>
      run(row.flight.callsign, `${sid}/${rwy} ${formatAltitude(initial, transAlt)}`, {
        type: 'assign',
        callsign: row.flight.callsign,
        sid,
        rwy,
        initial,
      }),
    [run, transAlt],
  );

  const openSidPicker = useCallback(
    (row: Row, rwy?: string) => {
      const r = rwy ?? row.plan?.rwy ?? row.current?.rwy ?? state?.settings.depRwys[0];
      if (r) setSidPicker({ row, rwy: r });
    },
    [state],
  );

  const editCell = useCallback(
    (row: Row, c: Column, seed?: string) => {
      if (row.status === 'vfr' && (c === 'rwy' || c === 'sid' || c === 'cfl')) return;
      setSelected(row.flight.callsign);
      setCol(c);
      if (blocked()) return;
      if (c === 'rwy') setRwyPicker(row);
      else if (c === 'sid') openSidPicker(row);
      else if (c === 'gnd') setGroundMenu(row);
      else if (c === 'req') setRequestMenu(row);
      // Render the editor (and focus it) before the next key arrives, or fast typing loses characters.
      else flushSync(() => setEditing({ callsign: row.flight.callsign, col: c, seed }));
    },
    [openSidPicker, setSelected, setCol, blocked],
  );

  const commit = useCallback(
    (row: Row, c: Editing['col'], value: string): string | undefined => {
      const cs = row.flight.callsign;
      if (c === 'tobt') {
        const v = value.trim();
        if (!/^(([01]\d|2[0-3])[0-5]\d)?$/.test(v)) return 'HHMM (UTC), or empty to remove the TOBT';
        runCdm(cs, v ? `TOBT ${v}` : 'TOBT removed', 'setTobt', v);
      } else if (c === 'cfl') {
        const p = parseAltitude(value, transAlt);
        if ('error' in p) return p.error;
        run(cs, `CFL ${formatAltitude(p.ft, transAlt)}`, { type: 'setClearedAlt', callsign: cs, altitude: p.ft });
      } else if (c === 'note') {
        const v = value.trim();
        if ([...v].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) return 'no control characters';
        if (v.length > 200) return `at most 200 characters (${v.length})`; // backend limit
        run(cs, v ? 'note' : 'note removed', { type: 'setNote', callsign: cs, text: v });
      } else if (c === 'rmk') {
        const v = value.trim();
        if (!/^[\x20-\x7E]*$/.test(v)) return 'letters, digits and punctuation only (no umlauts)';
        if (v.length > 100) return `at most 100 characters (${v.length})`; // backend limit
        run(cs, v ? `RMK ${v}` : 'RMK removed', { type: 'setScratchpad', callsign: cs, text: v });
      } else {
        const v = value.trim();
        // Empty means "give me a new code" from CCAMS / TopSky.
        if (v === '') {
          const before = row.flight.squawk;
          // shortcut: shares the one pending slot per flight with TOBT/REA; a second wait replaces the first
          run(cs, 'new squawk', { type: 'assignSquawk', callsign: cs }).then(
            (ok) => ok && setCdmPending((p) => ({ ...p, [cs]: { kind: 'sqk', target: before, label: 'new squawk', since: Date.now() } })),
          );
        } else if (!/^[0-7]{4}$/.test(v)) return 'four digits 0–7, or empty for a new code';
        else run(cs, `squawk ${v}`, { type: 'setSquawk', callsign: cs, squawk: v });
      }
      setEditing(undefined);
      return undefined;
    },
    [run, runCdm, transAlt],
  );

  /** Clearance modal for open flights, revoke modal for cleared ones. */
  const openClearance = useCallback(
    (row: Row) => {
      if (row.status === 'vfr' || blocked()) return;
      if (row.status !== 'cleared' && (row.status === 'nosid' || !row.plan)) return editCell(row, 'sid');
      setClearance(row);
    },
    [editCell, blocked],
  );

  /** Selects the flight and brings it into view, also when it already was selected or sits in the folded section. */
  const showFlight = useCallback(
    (cs: string) => {
      if (!showCleared && cleared.some((r) => r.flight.callsign === cs)) toggleCleared();
      setSelected(cs);
      setCol(undefined);
      document.querySelector(`[data-callsign="${CSS.escape(cs)}"]`)?.scrollIntoView({ block: 'nearest' });
    },
    [showCleared, cleared, toggleCleared, setSelected, setCol],
  );

  /** Writes whatever is still missing (route, climb), then the clearance flag. */
  const confirmClearance = useCallback(
    async (row: Row, startup: boolean, dcl: boolean, remarks?: string) => {
      setClearance(undefined);
      const cs = row.flight.callsign;
      if (row.status === 'cleared') {
        // Stays selected: it reappears in the open list right away.
        run(cs, 'clearance revoked', { type: 'setCleared', callsign: cs, cleared: false });
        return;
      }
      const plan = row.plan;
      if (!plan) return;
      // the flight stays selected in its new section, unless start-up moves it into the collapsed "Start-up given"
      if (startup && !dcl && !showCleared) {
        const idx = open.indexOf(row);
        const next = open[idx + 1] ?? open[idx - 1];
        if (next && selectedRef.current === cs) setSelected(next.flight.callsign);
      }
      setCol(undefined);

      const routeOk = row.explicit && row.current?.sid === plan.sid && row.current?.rwy === plan.rwy;
      if (!routeOk) {
        if (!(await assign(row, plan.sid, plan.rwy, plan.initial))) return;
      } else if (row.flight.clearedAlt !== plan.initial) {
        if (
          !(await run(cs, `CFL ${formatAltitude(plan.initial, transAlt)}`, { type: 'setClearedAlt', callsign: cs, altitude: plan.initial }))
        )
          return;
      }
      // By datalink the flag follows the pilot's WILCO (backend); by voice it is set right away.
      if (dcl) run(cs, 'DCL sent', { type: 'sendDcl', callsign: cs, sid: plan.sid, rwy: plan.rwy, startup, remarks });
      else run(cs, startup ? 'clearance + start-up' : 'clearance', { type: 'setCleared', callsign: cs, cleared: true, startup });
    },
    [assign, open, run, setSelected, setCol, transAlt, showCleared],
  );

  /** Datalink request answered with "revert to voice"; the flight stays open for a voice clearance. */
  /** Takes back only the start-up: the flight keeps its clearance and goes back to "Cleared, awaiting start-up". */
  const revokeStartup = useCallback(
    (row: Row) => {
      setClearance(undefined);
      const cs = row.flight.callsign;
      run(cs, 'start-up revoked', { type: 'setGroundState', callsign: cs, state: 'NSTS' });
    },
    [run],
  );

  const rejectDcl = useCallback(
    (row: Row) => {
      setClearance(undefined);
      const cs = row.flight.callsign;
      run(cs, 'DCL → voice', { type: 'rejectDcl', callsign: cs });
    },
    [run],
  );

  /** Start-up for a flight that already has its clearance: opens the start-up dialog. */
  const startup = useCallback(
    (row: Row) => {
      const cs = row.flight.callsign;
      if (!awaitsStartup(row)) return setMessage({ text: `${cs}: start-up only for cleared flights before start-up`, error: true });
      if (!blocked()) setStartupRow(row);
    },
    [blocked],
  );

  /** From the start-up dialog; the row moves to the bottom group with the next update. */
  const confirmStartup = useCallback(
    (row: Row, opts: { frequency?: string; manual?: boolean }) => {
      const cs = row.flight.callsign;
      setStartupRow(undefined);
      run(cs, opts.manual ? 'ST-UP only' : opts.frequency ? `start-up, ${opts.frequency}` : 'start-up', {
        type: 'startup',
        callsign: cs,
        ...opts,
      });
    },
    [run],
  );

  const settings = useCallback(
    (patch: Omit<Extract<UiRequest, { type: 'settings' }>, 'type'>) =>
      request({ type: 'settings', ...patch }).then((r) => !r.ok && setMessage({ text: `Setting failed – ${r.error}`, error: true })),
    [request],
  );

  // Keyboard: active whenever no dialog or inline editor is open (they handle their own keys).
  const keyState = useRef({ visible, state });
  keyState.current = { visible, state };
  useEffect(() => {
    if (dialogOpen || editing) return;
    const onKey = (e: KeyboardEvent) => {
      // A dialog that just closed on this very key (e.g. Enter = confirm) must not trigger the list again.
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const { visible, state } = keyState.current;
      /** R: the pilot asked for what the flight's list waits for. */
      const pilotRequest = (row: Row) => {
        const { callsign, cdm } = row.flight;
        if (row.status !== 'cleared') run(callsign, 'REQ Clearance', { type: 'vsidRequest', callsign, request: 'Clearance' });
        else if (awaitsStartup(row))
          // ASRT now unless the CDM plugin has one (toggleAsrt would clear it); one after the other, so the footer ends on the last step
          run(callsign, 'REQ Startup', { type: 'vsidRequest', callsign, request: 'Startup' }).then(
            (ok) => ok && !cdm?.asrt && run(callsign, 'REQ Startup + ASRT now', { type: 'cdm', callsign, action: 'toggleAsrt' }),
          );
        else setMessage({ text: `${callsign}: start-up already given – no request`, error: true });
      };
      const col = colRef.current;
      const current = visible.find((r) => r.flight.callsign === selectedRef.current);
      const idx = current ? visible.indexOf(current) : -1;
      const move = (to: number) => visible.length && setSelected(visible[Math.max(0, Math.min(visible.length - 1, to))].flight.callsign);
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

      // Typing on a value field starts editing it with that character.
      if (current && col === 'cfl' && /^[0-9fa]$/.test(key) && current.status !== 'vfr') {
        editCell(current, 'cfl', key.toUpperCase());
        return e.preventDefault();
      }
      if (current && col === 'sqk' && /^[0-7]$/.test(key)) {
        editCell(current, 'sqk', key);
        return e.preventDefault();
      }

      switch (key) {
        case 'ArrowDown':
        case 'j':
          move(idx + 1);
          break;
        case 'ArrowUp':
        case 'k':
          move(idx - 1);
          break;
        case 'ArrowRight':
          setCol(col ? COLUMNS[Math.min(COLUMNS.length - 1, COLUMNS.indexOf(col) + 1)] : COLUMNS[0]);
          break;
        case 'ArrowLeft':
          setCol(col ? COLUMNS[COLUMNS.indexOf(col) - 1] : COLUMNS.at(-1)); // left of the first field: no field
          break;
        case 'Home':
          move(0);
          break;
        case 'End':
          move(visible.length - 1);
          break;
        case 'Escape':
          setCol(undefined);
          break;
        case 'Enter':
        case 'F2':
          if (e.repeat || !current) break;
          if (col) editCell(current, col);
          // cleared, start-up still open: Enter gives start-up; revoke stays on C
          else if (awaitsStartup(current)) startup(current);
          else openClearance(current);
          break;
        case 'c':
          if (!e.repeat && current) openClearance(current);
          break;
        case 'r':
          if (!current) break;
          if (e.shiftKey) editCell(current, 'rwy');
          else if (!e.repeat) pilotRequest(current);
          break;
        case 's':
          if (current) editCell(current, 'sid');
          break;
        case 'a':
          if (current) editCell(current, 'cfl');
          break;
        case 'q':
          if (current) editCell(current, 'sqk');
          break;
        case 'g':
          if (!e.repeat && current) editCell(current, 'gnd');
          break;
        case 'w':
          if (!e.repeat && current) editCell(current, 'req');
          break;
        case 'p':
          if (current) editCell(current, 'rmk');
          break;
        case 'i':
          if (current) editCell(current, 'note');
          break;
        case 'b':
          if (current) editCell(current, 'tobt');
          break;
        case 't':
          if (!e.repeat && current) runCdm(current.flight.callsign, 'TOBT now', 'readyTobt');
          break;
        case 'e':
          if (!e.repeat && current) runCdm(current.flight.callsign, 'ASRT + REA', 'asrtRea');
          break;
        case 'n':
          if (!e.repeat && current) {
            const remove = e.shiftKey;
            runCdm(current.flight.callsign, remove ? 'REA removed' : 'REA', remove ? 'removeRea' : 'setRea');
          }
          break;
        case 'm':
          if (!e.repeat && current) setCdmMenu(current);
          break;
        case 'u':
          if (!e.repeat && current) startup(current);
          break;
        case 'x':
          toggleCleared();
          break;
        case 'l':
          if (state) settings({ lvp: !state.settings.lvp });
          break;
        case 'f':
          // Shift+F: the ES flight plan of the selected flight
          if (e.shiftKey) {
            if (current) setFlightPlan(current);
          } else setJump(true);
          break;
        case '/':
          setJump(true);
          break;
        case '?':
          setHelp(true);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialogOpen, editing, editCell, openClearance, startup, toggleCleared, settings, setSelected, setCol, run, runCdm]);

  return (
    <div className="flex h-screen flex-col">
      <TopBar
        state={state}
        connected={connected}
        rows={allRows}
        user={user}
        dclSound={dclSound}
        onDclSound={setDclSound}
        showCtot={showCtot}
        onShowCtot={setShowCtot}
        onSettings={settings}
        onHelp={() => setHelp(true)}
        onToken={() => setTokenOpen(true)}
        onPluginHelp={() => setPluginHelp(true)}
        onDatalink={request}
      />

      <main className="min-h-0 flex-1 overflow-auto">
        {state ? (
          <FlightTable
            awaiting={awaiting}
            open={open}
            cleared={cleared}
            showCleared={showCleared}
            showCtot={showCtot}
            sorts={sorts}
            onSort={sortBy}
            selected={selected}
            col={col}
            editing={editing}
            allSids={state?.allSids ?? []}
            transAlt={transAlt}
            now={now}
            rowState={rowState}
            cdmPending={cdmPending}
            onToggleCleared={toggleCleared}
            onShowFlight={showFlight}
            onFocusCell={(cs, c) => {
              setSelected(cs);
              setCol(c);
            }}
            onEditCell={editCell}
            onCommit={commit}
            onCancelEdit={() => setEditing(undefined)}
            onClearance={openClearance}
            onStartup={startup}
          />
        ) : (
          <p className="p-6 text-muted-foreground">
            {!connected
              ? 'Connecting to backend …'
              : noAirport
                ? `No airport to show – ${noAirport}. Connect the EuroScope plugin, or open a fixed airport with ?airport=ICAO.`
                : 'Waiting for data …'}
          </p>
        )}
      </main>

      <DetailPanel row={current} transAlt={transAlt} onPick={(row, c) => assign(row, c.sid, c.rwy, c.initial)} />

      <footer className="flex items-center gap-4 border-t bg-muted/30 px-4 py-1.5 text-xs text-muted-foreground">
        {state && (
          <span
            className={cn(
              'font-mono whitespace-nowrap',
              state.plugin.version && state.plugin.version !== state.plugin.required && 'text-red-300',
            )}
            title={`Server needs plugin ${state.plugin.required}; ${state.plugin.version ? `EuroScope runs ${state.plugin.version}` : 'no plugin connected'}`}
          >
            v{state.plugin.required}
            {state.plugin.version && state.plugin.version !== state.plugin.required && ` · plugin ${state.plugin.version}`}
          </span>
        )}
        {SHORTCUTS.filter((s) => s.footer).map((s) => (
          <span key={s.label} className="flex items-center gap-1 whitespace-nowrap">
            {s.keys.map((k) => (
              <Kbd key={k}>{k}</Kbd>
            ))}
            {s.footer}
          </span>
        ))}
        {message && (
          <span className={message.error ? 'ml-auto truncate text-red-300' : 'ml-auto truncate text-emerald-300'}>{message.text}</span>
        )}
      </footer>

      <RwyPicker
        row={rwyPicker}
        state={state}
        onClose={() => setRwyPicker(undefined)}
        onPick={(rwy) => {
          const row = rwyPicker;
          setRwyPicker(undefined);
          if (row) {
            setCol('sid');
            openSidPicker(row, rwy);
          }
        }}
      />
      <SidPicker
        row={sidPicker?.row}
        rwy={sidPicker?.rwy}
        state={state}
        onClose={() => setSidPicker(undefined)}
        onChangeRwy={() => {
          const row = sidPicker?.row;
          setSidPicker(undefined);
          if (row) {
            setCol('rwy');
            setRwyPicker(row);
          }
        }}
        onPick={(sid, rwy, initial) => {
          if (sidPicker) assign(sidPicker.row, sid, rwy, initial);
          setSidPicker(undefined);
        }}
      />
      <StartupDialog
        row={startupRow}
        frequencies={state?.startupFrequencies}
        onClose={() => setStartupRow(undefined)}
        onConfirm={confirmStartup}
      />
      <ClearanceDialog
        // live row: a TOBT set in the dialog shows up there
        row={clearance && (allRows.find((r) => r.flight.callsign === clearance.flight.callsign) ?? clearance)}
        allSids={state?.allSids ?? []}
        transAlt={transAlt}
        atis={depAtis(state?.atis)}
        now={now}
        onClose={() => setClearance(undefined)}
        onConfirm={confirmClearance}
        onRejectDcl={rejectDcl}
        onRevokeStartup={revokeStartup}
        onTobt={(row, v) => commit(row, 'tobt', v)}
      />
      <CdmMenu
        row={cdmMenu}
        problem={state?.cdmMaster.problem}
        onClose={() => setCdmMenu(undefined)}
        onRun={(action, label, time) => {
          const cs = cdmMenu!.flight.callsign;
          setCdmMenu(undefined);
          runCdm(cs, action === 'setTobt' && !time ? 'TOBT removed' : label, action, time);
        }}
      />
      <GroundMenu
        row={groundMenu}
        onClose={() => setGroundMenu(undefined)}
        onPick={(state, label) => {
          const cs = groundMenu!.flight.callsign;
          setGroundMenu(undefined);
          run(cs, label, { type: 'setGroundState', callsign: cs, state });
        }}
      />
      <RequestMenu
        row={requestMenu}
        onClose={() => setRequestMenu(undefined)}
        onPick={(request) => {
          const cs = requestMenu!.flight.callsign;
          setRequestMenu(undefined);
          run(cs, `REQ ${request}`, { type: 'vsidRequest', callsign: cs, request });
        }}
      />
      <FlightPlanDialog
        row={flightPlan}
        onClose={() => setFlightPlan(undefined)}
        onSave={(row, field, value) =>
          run(row.flight.callsign, `flight plan ${field} ${value || '(empty)'}`, {
            type: 'setFlightPlan',
            callsign: row.flight.callsign,
            field,
            value,
          })
        }
      />
      <HelpDialog open={help} onClose={() => setHelp(false)} />
      <PluginDialog open={pluginHelp} onClose={() => setPluginHelp(false)} />
      {user && <TokenDialog open={tokenOpen} user={user} onClose={() => setTokenOpen(false)} onChanged={() => onUserChanged?.()} />}
      <JumpDialog
        open={jump}
        rows={[...awaiting, ...open, ...cleared]}
        onClose={() => setJump(false)}
        onJump={(cs) => {
          if (cleared.some((r) => r.flight.callsign === cs) && !showCleared) toggleCleared();
          setSelected(cs);
          setJump(false);
        }}
      />
    </div>
  );
}
