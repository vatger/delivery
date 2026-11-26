import { CommandList, DocsLink, SetupSteps } from '@/components/help-content';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export function PluginDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>EuroScope plugin</DialogTitle>
          <DialogDescription>Setup once, then the commands you type into the EuroScope command line.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-[2fr_3fr] gap-8 text-sm">
          <div>
            <h3 className="mb-2 font-medium">Setup</h3>
            <SetupSteps />
          </div>
          <div>
            <h3 className="mb-2 font-medium">Commands</h3>
            <CommandList />
          </div>
        </div>
        <DocsLink page="setup" />
      </DialogContent>
    </Dialog>
  );
}
