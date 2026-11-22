import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { STATUS_COLOR, STATUS_LABEL, type Status } from '@/lib/flight-status';
import { cn } from '@/lib/utils';
import { SHORTCUTS } from './shortcuts';

const LEGEND: { status: Status; text: string }[] = [
  { status: 'nosid', text: 'No rule matches – pick a SID by hand' },
  { status: 'todo', text: 'Suggestion (amber) not in EuroScope yet' },
  { status: 'ready', text: 'SID and climb set, clearance missing' },
  { status: 'cleared', text: 'Clearance given: “Cleared, awaiting start-up”, after start-up “Start-up given”' },
  { status: 'vfr', text: 'VFR, no SID' },
];

export function HelpDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Controls</DialogTitle>
          <DialogDescription>Everything works with mouse and keyboard. Clicking a field selects and edits it.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-[3fr_2fr] gap-8 text-sm">
          <dl className="space-y-2">
            {SHORTCUTS.map((s) => (
              <div key={s.label} className="flex items-center gap-3">
                <dt className="flex w-24 shrink-0 gap-1">
                  {s.keys.map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </dt>
                <dd>{s.label}</dd>
              </div>
            ))}
          </dl>
          <dl className="space-y-2">
            {LEGEND.map((l) => (
              <div key={l.status} className="flex gap-3">
                <dt className={cn('mt-0.5 h-4 w-1 shrink-0 rounded-full', STATUS_COLOR[l.status].stripe)} />
                <dd>
                  <span className={cn('font-medium', STATUS_COLOR[l.status].text)}>{STATUS_LABEL[l.status]}</span>
                  <span className="block text-muted-foreground">{l.text}</span>
                </dd>
              </div>
            ))}
            <div className="pt-2 text-muted-foreground">
              Initial climb shows <span className="font-mono text-foreground">5000 ft</span> up to the transition altitude and{' '}
              <span className="font-mono text-foreground">FL70</span> above it.
            </div>
          </dl>
        </div>
      </DialogContent>
    </Dialog>
  );
}
