import { DocsLink, ShortcutList, StatusLegend, TutorialLink } from '@/components/help-content';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export function HelpDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Controls</DialogTitle>
          <DialogDescription>Everything works with mouse and keyboard. Clicking a field selects and edits it.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-[3fr_2fr] gap-8 text-sm">
          <ShortcutList />
          <div className="space-y-2">
            <StatusLegend />
            <div className="pt-2 text-muted-foreground">
              Initial climb shows <span className="font-mono text-foreground">5000 ft</span> up to the transition altitude and{' '}
              <span className="font-mono text-foreground">FL70</span> above it.
            </div>
          </div>
        </div>
        <div className="flex gap-4">
          <DocsLink page="flight-list" />
          <TutorialLink />
        </div>
      </DialogContent>
    </Dialog>
  );
}
