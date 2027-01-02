import { Kbd } from '@/components/ui/kbd';
import { STATUS_COLOR, STATUS_LABEL } from '@/lib/flight-status';
import { COMMANDS, LEGEND, OPTIONAL, STEPS } from '@/lib/help';
import { cn } from '@/lib/utils';
import { SHORTCUTS } from './shortcuts';

// Shared by the help and plugin dialogs and the /docs pages.

export function ShortcutList() {
  return (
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
  );
}

export function StatusLegend() {
  return (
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
    </dl>
  );
}

export function SetupSteps() {
  return (
    <>
      <ol className="list-decimal space-y-2 pl-5">
        {STEPS.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <p className="mt-3 text-muted-foreground">{OPTIONAL}</p>
    </>
  );
}

export function CommandList() {
  return (
    <dl className="space-y-2">
      {COMMANDS.map((c) => (
        <div key={c.cmd}>
          <dt className="font-mono text-xs text-foreground select-all">{c.cmd}</dt>
          <dd className="text-muted-foreground">{c.text}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TutorialLink() {
  return (
    <a href="/tutorial" target="_blank" rel="noreferrer" className="text-sm text-muted-foreground underline hover:text-foreground">
      Interactive tutorial
    </a>
  );
}

export function DocsLink({ page }: { page: string }) {
  return (
    <a href={`/docs/${page}`} target="_blank" rel="noreferrer" className="text-sm text-muted-foreground underline hover:text-foreground">
      More in the docs
    </a>
  );
}
