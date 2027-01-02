import { Check, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import type { StateMessage } from '@/lib/protocol';
import { type Box, nextStep, PARTS, placeCard, type Seen } from '@/lib/tutorial';
import { cn } from '@/lib/utils';

/** How often the card looks where its target is and whether the step is done. */
const TICK_MS = 150;
/** A closing dialog and the change it makes do not arrive at once: go back only after this many ticks without it. */
const BACK_TICKS = 4;
const PAD = 4;
/** Where the card stays while the user works: above the footer, which shows the outcome of each command. */
const CORNER = { right: 12, bottom: 44 };

const openDialog = () => document.querySelector('[role="dialog"][data-state="open"]');

function seen(x: Seen): boolean {
  if ('selected' in x) return !!document.querySelector(`[data-callsign="${x.selected}"][aria-selected="true"]`);
  const text = openDialog()?.textContent ?? '';
  return !!text && x.dialog.every((t) => text.includes(t));
}

/** The visible part of the target, a little larger than it. */
function boxOf(selector?: string): Box | undefined {
  const r = selector && document.querySelector(selector)?.getBoundingClientRect();
  if (!r) return undefined;
  const left = Math.max(0, r.left - PAD);
  const top = Math.max(0, r.top - PAD);
  return { left, top, width: Math.min(innerWidth, r.right + PAD) - left, height: Math.min(innerHeight, r.bottom + PAD) - top };
}

export function TutorialCard({ part, state, onPart }: { part: number; state: StateMessage; onPart(part: number): void }) {
  const { steps } = PARTS[part];
  const [at, setAt] = useState(0);
  const [box, setBox] = useState<Box>();
  const [dialog, setDialog] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const card = useRef<HTMLElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const step = steps[at];
  const action = !!step.done || !!step.seen;
  const lastStep = at === steps.length - 1;
  /** the first part only shows things: dim the rest, card next to the target */
  const tour = part === 0;
  const lastPart = part === PARTS.length - 1;

  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    let missing = 0;
    const tick = () => {
      const to = nextStep(steps, at, latest.current, seen);
      missing = to < at ? missing + 1 : 0;
      if (to > at || missing >= BACK_TICKS) setAt(to);
      setDialog(!!openDialog());
      const b = boxOf(step.target);
      setBox((old) => (JSON.stringify(old) === JSON.stringify(b) ? old : b));
    };
    tick();
    const t = setInterval(tick, TICK_MS);
    return () => clearInterval(t);
  }, [steps, at, step]);

  // Enter goes on while there is only something to read
  // biome-ignore lint/correctness/useExhaustiveDependencies: again on every step
  useEffect(() => next.current?.focus({ preventScroll: true }), [at]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the text decides the size
  useLayoutEffect(() => {
    if (card.current) setSize({ width: card.current.offsetWidth, height: card.current.offsetHeight });
  }, [at, part]);

  // The app listens on window and an open dialog on document: keep the card's own clicks and keys from both,
  // or a click here would close the dialog and Enter on a button would open a clearance.
  useEffect(() => {
    const el = card.current!;
    const stop = (e: Event) => e.stopPropagation();
    const key = (e: KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && e.stopPropagation();
    el.addEventListener('pointerdown', stop);
    el.addEventListener('keydown', key);
    return () => {
      el.removeEventListener('pointerdown', stop);
      el.removeEventListener('keydown', key);
    };
  }, []);

  return (
    <>
      {box && (
        <div
          aria-hidden
          // an open dialog already dims the page
          className={cn(
            'pointer-events-none fixed z-[60] rounded-md ring-2 ring-sky-400 transition-all duration-200',
            tour && !dialog && 'shadow-[0_0_0_100vmax_rgb(0_0_0/0.5)]',
          )}
          style={box}
        />
      )}
      <section
        ref={card}
        aria-label="Tutorial"
        // an open dialog takes the mouse from the rest of the page; no focus on click, so the app's keys keep working
        className="pointer-events-auto fixed z-[61] w-90 max-w-[calc(100vw-1.5rem)] space-y-3 rounded-lg border border-sky-400/50 bg-popover p-4 text-sm text-popover-foreground shadow-xl"
        style={tour ? placeCard(box, size, { width: innerWidth, height: innerHeight }) : CORNER}
        onMouseDown={(e) => e.preventDefault()}
      >
        <nav aria-label="Tutorial parts" className="-mt-1 flex items-center gap-1 text-xs">
          {PARTS.map((p, i) => (
            <button
              key={p.title}
              type="button"
              onClick={() => onPart(i)}
              aria-current={i === part ? 'step' : undefined}
              title={i === part ? 'Start this part again' : `Go to ${p.title}`}
              className={cn(
                'rounded px-1.5 py-0.5 hover:bg-accent',
                i === part ? 'bg-sky-400/15 font-medium text-sky-200' : 'text-muted-foreground',
              )}
            >
              {p.title}
            </button>
          ))}
          <a href="/" title="Exit the tutorial" aria-label="Exit the tutorial" className="ml-auto rounded p-1 hover:bg-accent">
            <X className="size-4" />
          </a>
        </nav>
        <div aria-live="polite" className="space-y-1.5">
          <h2 className="text-base font-semibold">{step.title}</h2>
          <p className="leading-relaxed text-muted-foreground">
            {step.text.split(/\[([^\]]+)\]/).map((t, i) =>
              // odd entries are the keys between the brackets
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed text
              i % 2 ? <Kbd key={i}>{t}</Kbd> : t,
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="mr-auto text-xs text-muted-foreground tabular-nums">
            {at + 1} / {steps.length}
          </span>
          {action ? (
            <>
              <span className="text-xs text-sky-300">Your turn</span>
              {/* own key: it must not take over the focused Next button, or Enter would restart instead of doing the step */}
              <Button key="restart" size="sm" variant="ghost" onClick={() => onPart(part)}>
                Restart part
              </Button>
            </>
          ) : (
            <>
              {at > 0 && !steps[at - 1].done && !steps[at - 1].seen && (
                <Button size="sm" variant="ghost" onClick={() => setAt(at - 1)}>
                  Back
                </Button>
              )}
              {lastStep && lastPart ? (
                <Button ref={next} size="sm" asChild>
                  <a href="/">
                    <Check /> Finish
                  </a>
                </Button>
              ) : (
                <Button key="next" ref={next} size="sm" onClick={() => (lastStep ? onPart(part + 1) : setAt(at + 1))}>
                  {lastStep ? `Next: ${PARTS[part + 1].title}` : 'Next'}
                </Button>
              )}
            </>
          )}
        </div>
      </section>
    </>
  );
}
