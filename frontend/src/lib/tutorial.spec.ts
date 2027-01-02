import { describe, expect, it } from 'vitest';
import { demoRequest, demoState, pilotWilco } from './demo';
import { toRow } from './flight-status';
import type { StateMessage, UiRequest } from './protocol';
import { nextStep, PARTS, placeCard, type Seen } from './tutorial';

const now = new Date('2027-01-02T23:50:00Z'); // the times cross midnight

function play(s: StateMessage, ...reqs: UiRequest[]) {
  for (const r of reqs) {
    const { state, result } = demoRequest(s, r, now);
    expect(result).toEqual({ type: 'cmdResult', ok: true });
    s = state;
  }
  return s;
}
const get = (s: StateMessage, cs: string) => s.flights.find((f) => f.callsign === cs)!;
const nothing = () => false;

describe('demo airport', () => {
  it('shows every status of the legend', () => {
    const statuses = new Set(demoState(now).flights.map((f) => toRow(f).status));
    expect([...statuses].sort()).toEqual(['cleared', 'nosid', 'ready', 'todo', 'vfr']);
  });

  it('approves start-up by default only inside the TSAT window', () => {
    const s = demoState(now);
    expect(get(s, 'DLH900').startup?.approved).toBe(true);
    expect(get(s, 'DLH5MV').startup).toEqual({ approved: false, reason: 'TSAT 0008Z in 18 min' });
    expect(get(s, 'DLH216').startup).toBeUndefined();
  });

  it('refuses start-up without clearance and leaves the state alone', () => {
    const s = demoState(now);
    const r = demoRequest(s, { type: 'startup', callsign: 'DLH5MV' }, now);
    expect(r.result.error).toBe('no clearance yet');
    expect(r.state).toBe(s);
  });

  it('replaces the SID in the route and takes start-up back with the clearance', () => {
    const s = play(
      demoState(now),
      { type: 'assign', callsign: 'DLH33A', sid: 'ANEKI1F', rwy: '25C', initial: 5000 },
      { type: 'setCleared', callsign: 'DLH33A', cleared: true, startup: true },
      { type: 'setCleared', callsign: 'DLH33A', cleared: false },
    );
    expect(get(s, 'DLH33A')).toMatchObject({ cleared: false, groundState: '', clearedAlt: 5000 });
    expect(get(s, 'DLH33A').route).toBe('ANEKI1F/25C ANEKI Y163 HERBI Y164 MOPAN LUTIX BENOT');
  });
});

describe('tutorial parts', () => {
  // what the app sends in each part after the tour, in their order; afterwards the part must be at its last card
  const clear = (callsign: string): UiRequest => ({ type: 'setCleared', callsign, cleared: true, startup: false });
  const SOLUTIONS: ((s: StateMessage) => StateMessage)[] = [
    (s) => play(s, { type: 'vsidRequest', callsign: 'DLH5MV', request: 'Clearance' }, clear('DLH5MV')),
    (s) => play(s, { type: 'assign', callsign: 'DLH33A', sid: 'ANEKI1F', rwy: '25C', initial: 5000 }, clear('DLH33A')),
    (s) =>
      play(
        s,
        { type: 'vsidRequest', callsign: 'DLH900', request: 'Startup' },
        { type: 'cdm', callsign: 'DLH900', action: 'toggleAsrt' },
        { type: 'startup', callsign: 'DLH900' },
      ),
    (s) => pilotWilco(play(s, { type: 'sendDcl', callsign: 'KAL530', sid: 'CINDY8S', rwy: '18', startup: false }), 'KAL530', now),
  ];

  it.each(PARTS.slice(1).map((p, i) => ({ ...p, solve: SOLUTIONS[i] })))('$title starts open and can be finished', ({ steps, solve }) => {
    const start = demoState(now);
    expect(steps.map((x) => !!x.done?.(start))).not.toContain(true);
    expect(nextStep(steps, 0, start, nothing)).toBe(0);
    expect(nextStep(steps, 0, solve(start), nothing)).toBe(steps.length - 1);
  });

  it('only names flights the demo has', () => {
    const known = demoState(now).flights.map((f) => f.callsign);
    for (const { steps } of PARTS)
      for (const { target } of steps) {
        const cs = /data-callsign="(\w+)"/.exec(target ?? '')?.[1];
        if (cs) expect(known).toContain(cs);
      }
  });

  it('goes back when the dialog of a step was closed, and on once the next thing is on screen', () => {
    const { steps } = PARTS[1];
    const s = demoState(now);
    const at = steps.findIndex((x) => x.dialog);
    expect(nextStep(steps, at, s, nothing)).toBe(at - 1);
    const open = (x: Seen) => 'dialog' in x;
    expect(nextStep(steps, at - 1, s, open)).toBe(at);
    expect(nextStep(steps, at, s, open)).toBe(at);
  });

  it('goes on when the clearance is opened without noting the request first', () => {
    const at = PARTS[1].steps.findIndex((x) => x.title === 'Note the request');
    expect(nextStep(PARTS[1].steps, at, demoState(now), (x) => 'dialog' in x)).toBe(at + 1);
  });
});

describe('placeCard', () => {
  const card = { width: 360, height: 200 };
  const view = { width: 1280, height: 800 };
  it.each([
    ['centre without target', undefined, { left: 460, top: 300 }],
    ['below', { left: 0, top: 100, width: 1280, height: 40 }, { left: 12, top: 152 }],
    ['above', { left: 0, top: 700, width: 1280, height: 100 }, { left: 12, top: 488 }],
    ['right of a tall dialog', { left: 300, top: 50, width: 500, height: 700 }, { left: 812, top: 50 }],
    ['left', { left: 700, top: 50, width: 500, height: 700 }, { left: 328, top: 50 }],
    ['corner when nothing fits', { left: 0, top: 50, width: 1280, height: 700 }, { left: 908, top: 588 }],
  ])('%s', (_, target, expected) => expect(placeCard(target, card, view)).toEqual(expected));
});
