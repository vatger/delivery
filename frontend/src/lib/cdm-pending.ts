import type { FlightView } from './protocol';

/**
 * A CDM function we started and wait for: the CDM plugin gives no answer, so we watch the data until it shows the
 * result. tobt: target "HHMM" ("" = TOBT removed), done once the CDM server has it too (no statusPending).
 * rea: target "REA" (set) or "" (removed), done once the CDM network status says so.
 * sqk: a new code from CCAMS/TopSky, which answer only through the data as well; target is the code before.
 */
export interface CdmPending {
  kind: 'tobt' | 'rea' | 'sqk';
  target: string;
  label: string;
  since: number;
}

/** CDM ignores a function silently (flight not ASEL, not our CDM position, tracked by someone else): give up then. */
export const CDM_PENDING_MS = 30_000;

export function hhmm(d: Date): string {
  return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** "TOBT now" is the minute the CDM plugin runs it, which may be the one after we sent it. */
function sameOrNextMinute(value: string | undefined, target: string): boolean {
  if (!value || !/^\d{4}$/.test(target)) return value === target;
  const m = Number(target.slice(0, 2)) * 60 + Number(target.slice(2)) + 1;
  const next = `${String(Math.floor(m / 60) % 24).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`;
  return value === target || value === next;
}

export function cdmPendingState(p: CdmPending, cdm: FlightView['cdm'], now: number, squawk = ''): 'done' | 'waiting' | 'timeout' {
  const done =
    p.kind === 'sqk'
      ? squawk !== p.target
      : p.kind === 'tobt'
        ? !cdm?.statusPending && (p.target === '' ? !cdm?.tobt : sameOrNextMinute(cdm?.tobt, p.target))
        : p.target === 'REA'
          ? cdm?.status === 'REA'
          : cdm?.status !== 'REA';
  if (done) return 'done';
  return now - p.since > CDM_PENDING_MS ? 'timeout' : 'waiting';
}
