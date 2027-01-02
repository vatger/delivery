import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export const input = 'rounded-md border bg-transparent px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-ring';

export type Tone = 'ok' | 'info' | 'warn' | 'none';

/** Status pill. */
export function Chip({ tone = 'none', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 text-xs whitespace-nowrap',
        tone === 'ok' && 'border-emerald-300/30 text-emerald-300',
        tone === 'info' && 'border-sky-300/30 text-sky-300',
        tone === 'warn' && 'border-amber-300/30 text-amber-300',
        tone === 'none' && 'text-muted-foreground',
        className,
      )}
    >
      {children}
    </span>
  );
}

export const dotTone: Record<Tone, string> = { ok: 'bg-emerald-300', info: 'bg-sky-300', warn: 'bg-amber-300', none: 'bg-muted' };

/** The layout of every admin tab: a list on the left (search, status), the detail on the right. */
export function MasterDetail({ side, children }: { side: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[300px_minmax(0,1fr)]">
      <aside className="flex min-h-0 flex-col border-r">{side}</aside>
      <section className="flex min-h-0 min-w-0 flex-col">{children}</section>
    </div>
  );
}

/** A row of the list; the amber dot marks unsaved changes. */
export function ListItem({
  active,
  dirty,
  title,
  sub,
  right,
  onClick,
}: {
  active: boolean;
  dirty?: boolean;
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'mb-0.5 w-full rounded-lg border border-transparent px-2.5 py-2 text-left hover:bg-muted',
        active && 'border-border bg-muted',
      )}
    >
      <span className="flex items-center gap-2 font-medium">
        {title}
        {dirty && <span className="size-2 rounded-full bg-amber-300" title="unsaved changes" />}
        <span className="ml-auto">{right}</span>
      </span>
      {sub && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{sub}</span>}
    </button>
  );
}

export function Card({ title, hint, action, children }: { title?: string; hint?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="mb-3.5 rounded-lg border bg-card p-3.5">
      {(title || action) && (
        <div className="mb-2.5 flex items-start justify-between gap-3">
          <div>
            {title && <h3 className="text-sm font-semibold">{title}</h3>}
            {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

/** Header of the detail: title, chips, right-hand info. */
export function DetailHead({ title, children, right }: { title: ReactNode; children?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
      <span className="flex-1" />
      {right}
    </div>
  );
}

/** Sticky bar under the detail: what is unsaved or wrong, and Discard / Save. */
export function SaveBar({
  status,
  canSave,
  canDiscard,
  onSave,
  onDiscard,
}: {
  status: ReactNode;
  canSave: boolean;
  canDiscard: boolean;
  onSave(): void;
  onDiscard(): void;
}) {
  return (
    <div className="flex items-center gap-3 border-t bg-card px-5 py-2.5">
      <span className="flex-1 text-sm">{status}</span>
      <Button variant="ghost" size="sm" disabled={!canDiscard} onClick={onDiscard}>
        Discard changes
      </Button>
      <Button size="sm" disabled={!canSave} onClick={onSave}>
        Save
      </Button>
    </div>
  );
}

/** Inline confirmation for destructive actions. */
export function Confirm({ text, action, onYes, onNo }: { text: ReactNode; action: string; onYes(): void; onNo(): void }) {
  return (
    <div className="mx-5 mt-3 flex items-center gap-3 rounded-lg border border-red-300/40 px-3 py-2 text-sm">
      <span className="flex-1">{text}</span>
      <Button variant="outline" size="sm" onClick={onNo}>
        Cancel
      </Button>
      <Button variant="destructive" size="sm" onClick={onYes}>
        {action}
      </Button>
    </div>
  );
}

export function Warn({ children }: { children: ReactNode }) {
  return <div className="m-2 rounded-lg border border-amber-300/35 bg-amber-300/10 px-2.5 py-2 text-xs">{children}</div>;
}
