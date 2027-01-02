import type { FlightView, StateMessage } from './protocol';

/** One card of the tutorial. In the texts, [C] is shown as a key. */
export interface Step {
  title: string;
  text: string;
  /** CSS selector of what to highlight; none: card in the middle */
  target?: string;
  /** action step, done once the simulated airport looks like this; no `done` and no `seen` = read and click Next */
  done?(s: StateMessage): boolean;
  /** action step, done once this is on screen */
  seen?: Seen;
  /** only makes sense while this dialog is open; closed without the action, the tutorial goes one step back */
  dialog?: string[];
}

/** A selected flight, or an open dialog that contains all these texts. */
export type Seen = { selected: string } | { dialog: string[] };

export interface Part {
  title: string;
  steps: Step[];
}

const row = (cs: string) => `[data-callsign="${cs}"]`;
const flight = (s: StateMessage, cs: string): FlightView | undefined => s.flights.find((f) => f.callsign === cs);
const DIALOG = '[role="dialog"][data-state="open"]';
const clearanceOf = (cs: string) => [cs, 'Check the clearance, then confirm'];
const RWY_PICKER = ['DLH33A', 'runway, then SID'];
const SID_PICKER = ['DLH33A', 'change runway'];
const STARTUP = ['DLH900', 'Approve start-up'];
const DCL_REQUEST = ['KAL530', 'DCL request'];

export const PARTS: Part[] = [
  {
    title: 'Tour',
    steps: [
      {
        title: 'Welcome to Delivery',
        text: 'This is the real interface with simulated flights at EDDF. Nothing here reaches EuroScope or a pilot, so try whatever you like. First a look around, then four typical jobs.',
      },
      {
        title: 'Airport, time and ATIS',
        text: 'UTC time and the current ATIS letters. A new letter blinks for 30 seconds. Point at a letter to read the whole ATIS.',
        target: '[data-tour="airport"]',
      },
      {
        title: 'Connections',
        text: 'Backend and EuroScope must be green. Next to them: who is connected (★ writes to EuroScope for everybody), the CDM master, where the SID rules come from and the DCL station. Amber or red means something needs your attention; point at it for the reason.',
        target: '[data-tour="links"]',
      },
      {
        title: 'Runways',
        text: 'Active runways, and how many flights are on their way to each departure runway.',
        target: '[data-tour="runways"]',
      },
      {
        title: 'Switches and help',
        text: 'Low visibility (LVP), the sound for new requests, vSID areas and rules, and staffed aprons. Help shows all keys and colours.',
        target: '[data-tour="switches"]',
      },
      {
        title: 'The flight list',
        text: 'Three sections: cleared flights that still wait for start-up, flights that wait for their clearance, and, folded at the bottom, flights with start-up given. Each is sorted by planned time.',
        target: 'main',
      },
      {
        title: 'What the colours mean',
        text: 'The stripe on the left: blue is ready for clearance, amber has a suggestion that is not written to EuroScope yet, green is cleared, grey is VFR. Red, like DLH760 here, has no matching SID: you pick one.',
        target: row('DLH760'),
      },
      {
        title: 'One flight',
        text: 'Delivery fills in SID, initial climb (CFL) and squawk. Amber values are what the clearance would still change in EuroScope. Click a field to edit it. The button on the right is always the next thing to do.',
        target: row('LOT3CG'),
      },
      {
        title: 'Details',
        text: 'Everything about the selected flight: route, times, equipment and all SIDs that fit, the best one first. A click on a SID writes it to EuroScope.',
        target: 'main + div',
      },
      {
        title: 'Keyboard',
        text: 'Everything works with the mouse, but keys are faster. The most important ones are always down here, [?] shows all of them.',
        target: 'footer',
      },
    ],
  },
  {
    title: 'Clearance',
    steps: [
      {
        title: 'DLH5MV calls for clearance',
        text: 'Select the flight: click its callsign, use [↑] [↓], or press [F] and type it.',
        target: row('DLH5MV'),
        seen: { selected: 'DLH5MV' },
      },
      {
        title: 'Note the request',
        text: 'Press [R]. The flight moves to the top of the Clearance section and REQ shows its place in the queue and how long the pilot has been waiting. Handy when several call at once. With a single caller you can skip this and open the clearance right away with [⏎].',
        target: row('DLH5MV'),
        done: (s) => flight(s, 'DLH5MV')?.request?.type === 'clearance',
        seen: { dialog: clearanceOf('DLH5MV') },
      },
      {
        title: 'Open the clearance',
        text: 'Press [⏎] or [C], or click Clearance on the right.',
        target: row('DLH5MV'),
        seen: { dialog: clearanceOf('DLH5MV') },
      },
      {
        title: 'Read it to the pilot',
        text: 'SID, runway, initial climb and squawk: everything you need for the clearance. Start-up stays off because the TSAT is still too far away. Readback correct? Confirm with [⏎].',
        target: DIALOG,
        dialog: clearanceOf('DLH5MV'),
        done: (s) => !!flight(s, 'DLH5MV')?.cleared,
      },
      {
        title: 'Cleared',
        text: 'The clearance flag is set in EuroScope and DLH5MV now waits for start-up in the top section. Cleared the wrong flight? [C] on it takes the clearance back.',
        target: row('DLH5MV'),
      },
    ],
  },
  {
    title: 'Other runway',
    steps: [
      {
        title: 'DLH33A cannot take runway 18',
        text: 'The pilot asks for 25C instead. Select DLH33A.',
        target: row('DLH33A'),
        seen: { selected: 'DLH33A' },
      },
      {
        title: 'Change the runway',
        text: 'Press [Shift+R], or click the runway in the row. To change only the SID, use [S].',
        target: row('DLH33A'),
        seen: { dialog: RWY_PICKER },
      },
      {
        title: 'Pick 25C',
        text: 'The active departure runways are on top, each with the SID that fits. Click 25C, or choose with [↑] [↓] and [⏎].',
        target: DIALOG,
        dialog: RWY_PICKER,
        seen: { dialog: SID_PICKER },
      },
      {
        title: 'Pick the SID',
        text: 'The SIDs under “Matching rules” fit route and aircraft. Take ANEKI1F with [⏎].',
        target: DIALOG,
        dialog: SID_PICKER,
        done: (s) => flight(s, 'DLH33A')?.rwy === '25C',
      },
      {
        title: 'Open the clearance',
        text: 'SID, runway and the new initial climb are written to EuroScope. “manual” marks a SID that differs from the suggestion. Press [C].',
        target: row('DLH33A'),
        seen: { dialog: clearanceOf('DLH33A') },
      },
      {
        title: 'Check and confirm',
        text: 'The dialog points out the difference from the suggestion. That is intended here, so confirm with [⏎].',
        target: DIALOG,
        dialog: clearanceOf('DLH33A'),
        done: (s) => flight(s, 'DLH33A')?.rwy === '25C' && !!flight(s, 'DLH33A')?.cleared,
      },
      {
        title: 'Done',
        text: 'DLH33A is cleared from 25C. The same way works for a flight with a red stripe: pick a SID, then clear it.',
        target: row('DLH33A'),
      },
    ],
  },
  {
    title: 'Start-up',
    steps: [
      {
        title: 'DLH900 is ready for start-up',
        // no action: the first flight of the list is selected from the start
        text: 'The flight has its clearance and waits in the top section. Now the pilot calls for start-up.',
        target: row('DLH900'),
      },
      {
        title: 'Note the request',
        text: 'With DLH900 selected, press [R]. On a cleared flight this records the start-up request and the time the pilot was ready (ASRT).',
        target: row('DLH900'),
        done: (s) => !!flight(s, 'DLH900')?.cdm?.asrt,
        seen: { dialog: STARTUP },
      },
      {
        title: 'Check the TSAT',
        text: 'Green means start-up is allowed now: 5 minutes before until 5 minutes after the TSAT. If it were too early, you would tell the pilot to wait for the TSAT. Press [⏎] or [U].',
        target: row('DLH900'),
        seen: { dialog: STARTUP },
      },
      {
        title: 'Approve start-up',
        text: 'Give start-up and the apron frequency shown here, then press [⏎].',
        target: DIALOG,
        dialog: STARTUP,
        done: (s) => flight(s, 'DLH900')?.groundState === 'ST-UP',
      },
      {
        title: 'Handed over',
        text: 'The ground state is START UP and the flight moved to this section. [X] folds it open and closed. If the TSAT is green already at the clearance, you can give both at once: [U] in the clearance dialog switches start-up on and off.',
        target: '[data-tour="started"]',
      },
    ],
  },
  {
    title: 'DCL',
    steps: [
      {
        title: 'A clearance request by datalink',
        text: 'KAL530 asked for its clearance by DCL. While a request waits, this section header stays in sight. Click the DCL badge in it, or select KAL530.',
        target: '[data-tour="clearance"]',
        seen: { selected: 'KAL530' },
      },
      {
        title: 'Open the request',
        text: 'Press [⏎] or [C], as for a clearance by voice.',
        target: row('KAL530'),
        seen: { dialog: DCL_REQUEST },
      },
      {
        title: 'Check and send',
        text: 'You see the pilot’s request and the text that goes out. The pilot reported ATIS K, but L is current: the clearance says L. Send it with [⏎]. [V] would send the pilot to voice instead.',
        target: DIALOG,
        dialog: DCL_REQUEST,
        done: (s) => flight(s, 'KAL530')?.dcl?.status !== 'RCD',
      },
      {
        title: 'Waiting for the pilot',
        text: 'The clearance is sent, but the flight is not cleared yet. That takes the pilot’s answer, a few seconds here.',
        target: row('KAL530'),
        done: (s) => ['DONE', 'VOICE'].includes(flight(s, 'KAL530')?.dcl?.status ?? ''),
      },
      {
        title: 'That was the last one',
        text: 'After WILCO the clearance flag is set automatically. On UNABLE, or after [V], the flight stays open and you clear it by voice. You can keep trying things here, or exit and start with your own EuroScope.',
        target: row('KAL530'),
      },
    ],
  },
];

/**
 * Where the tutorial is after an update: behind the last action that has been done, so somebody who is faster than the
 * cards is not asked to do it again; one back when the dialog a step needs was closed.
 */
export function nextStep(steps: Step[], at: number, s: StateMessage, seen: (x: Seen) => boolean): number {
  for (let i = steps.length - 1; i >= at; i--) if (steps[i].done?.(s)) return Math.min(i + 1, steps.length - 1);
  const step = steps[at];
  if (step.seen && seen(step.seen)) return Math.min(at + 1, steps.length - 1);
  if (step.dialog && !seen({ dialog: step.dialog })) return Math.max(0, at - 1);
  return at;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const GAP = 12;

/** Top left corner of the card: below, above, right or left of the target, wherever it fits; else the bottom right corner. */
export function placeCard(target: Box | undefined, card: { width: number; height: number }, view: { width: number; height: number }) {
  if (!target) return { left: (view.width - card.width) / 2, top: (view.height - card.height) / 2 };
  const clamp = (v: number, max: number) => Math.max(GAP, Math.min(v, max - GAP));
  const left = clamp(target.left, view.width - card.width);
  const top = clamp(target.top, view.height - card.height);
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  if (bottom + GAP + card.height + GAP <= view.height) return { left, top: bottom + GAP };
  if (target.top - GAP - card.height >= GAP) return { left, top: target.top - GAP - card.height };
  if (right + GAP + card.width + GAP <= view.width) return { left: right + GAP, top };
  if (target.left - GAP - card.width >= GAP) return { left: target.left - GAP - card.width, top };
  return { left: view.width - card.width - GAP, top: view.height - card.height - GAP };
}
