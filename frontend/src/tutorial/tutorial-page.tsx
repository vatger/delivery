import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import App from '@/App';
import type { useAirport } from '@/hooks/use-airport';
import { demoRequest, demoState, pilotWilco } from '@/lib/demo';
import type { CmdResult, StateMessage, UiRequest } from '@/lib/protocol';
import { TutorialCard } from './tutorial-card';

const WILCO_MS = 4000;

type Source = ReturnType<typeof useAirport>;
const Demo = createContext<Source | undefined>(undefined);
const useDemo = () => useContext(Demo)!;

/** /tutorial, public (no login): the real app on a simulated airport, and a card that leads through it. */
export function TutorialPage() {
  const [part, setPart] = useState(0);
  // every part starts on a fresh airport; the new key also closes open dialogs and drops the selection
  const [run, setRun] = useState(0);
  return (
    <TutorialRun
      key={run}
      part={part}
      onPart={(p) => {
        setPart(p);
        setRun((n) => n + 1);
      }}
    />
  );
}

function TutorialRun({ part, onPart }: { part: number; onPart(part: number): void }) {
  const [state, setState] = useState(() => demoState(new Date()));
  // requests may follow each other faster than React renders
  const latest = useRef(state);
  const update = useCallback((s: StateMessage) => {
    latest.current = s;
    setState(s);
  }, []);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const request = useCallback(
    async (req: UiRequest): Promise<CmdResult> => {
      const { state: next, result } = demoRequest(latest.current, req, new Date());
      update(next);
      if (req.type === 'sendDcl' && result.ok)
        timer.current = setTimeout(() => update(pilotWilco(latest.current, req.callsign, new Date())), WILCO_MS);
      return result;
    },
    [update],
  );

  return (
    <Demo.Provider value={{ state, noAirport: undefined, connected: true, request }}>
      <App useSource={useDemo} />
      <TutorialCard part={part} state={state} onPart={onPart} />
    </Demo.Provider>
  );
}
