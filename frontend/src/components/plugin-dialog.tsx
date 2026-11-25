import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

// Mirrors the plugin's OnCompileCommand (plugin/DeliveryPlugin.cpp); keep both in step.
const COMMANDS: { cmd: string; text: string }[] = [
  {
    cmd: '.delivery token <token>',
    text: 'Ties the plugin to your login. The key icon in the top bar creates it and shows this command ready to copy.',
  },
  {
    cmd: '.delivery server <ws(s)://host[:port]>',
    text: 'Backend to connect to; the key icon shows the one of this page. Default ws://localhost:8080 (local test).',
  },
  {
    cmd: '.delivery airport <ICAO> | auto',
    text: 'Airport to serve. auto: from your callsign (EDDK_DEL), else the first active departure runway.',
  },
  {
    cmd: '.delivery vsid [<folder> | auto]',
    text: 'Sends the vSID airport configs again; with a folder uses that one (vsid/vSID Airportconfig).',
  },
  { cmd: '.delivery grp [<file> | auto]', text: 'Sends the GRP stands again (GRpluginStands.txt), for the apron frequency.' },
  { cmd: '.delivery hoppie <logon code>', text: 'Your Hoppie logon code for datalink clearances (DCL).' },
  {
    cmd: '.delivery dcl on | off',
    text: 'DCL station on / off; only with a PDC text for the airport (admin area, else TopSkyCPDLC.txt). Not together with TopSky’s DCL on the same station.',
  },
  { cmd: '.delivery dcl station <ICAO>', text: 'Hoppie station name, default the airport.' },
  { cmd: '.delivery readonly on | off', text: 'Blocks every write to EuroScope (observer stays read-only anyway).' },
  {
    cmd: '.delivery gnd',
    text: 'Diagnosis: lists each flight with ground state, position and why it is (not) in the list; toggles logging of Ground Radar broadcasts.',
  },
];

const STEPS = [
  'Put DeliveryPlugin.dll into a folder Delivery next to the vSID and GRP folders of your sector package (Plugins\\Delivery). Then vSID configs and GRP stands are found on their own.',
  'Load it in EuroScope (OTHER SET → Plug-ins) before opening the ground radar ASR, and allow it under “Allowed to draw on types” for “Ground Radar display” – needed for clearance flag, CCAMS/TopSky and CDM functions.',
  'In the web UI click the key icon and create a token. Type the two shown commands (.delivery server and .delivery token) into EuroScope, then save the EuroScope settings, so server and token stay.',
  'The top bar shows EuroScope connected. READ-ONLY means you are an observer, or another controller works the airport.',
];

const OPTIONAL =
  'Optional in EuroScope: CCAMS or TopSky (squawks), CDM plugin (TOBT/TSAT, CDM menu M), Ground Radar plugin (ground states, stands), vSID folder (SID rules), Hoppie logon (DCL), TopSkyCPDLC.txt (PDC text when the admin area has none).';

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
            <ol className="list-decimal space-y-2 pl-5">
              {STEPS.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            <p className="mt-3 text-muted-foreground">{OPTIONAL}</p>
          </div>
          <div>
            <h3 className="mb-2 font-medium">Commands</h3>
            <dl className="space-y-2">
              {COMMANDS.map((c) => (
                <div key={c.cmd}>
                  <dt className="font-mono text-xs text-foreground select-all">{c.cmd}</dt>
                  <dd className="text-muted-foreground">{c.text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
