import type { Status } from '@/lib/flight-status';

// Single source for the plugin dialog, the help dialog and /docs.

// Mirrors the plugin's OnCompileCommand (plugin/DeliveryPlugin.cpp); keep both in step.
export const COMMANDS: { cmd: string; text: string }[] = [
  {
    cmd: '.vdel connect <ws(s)://host[:port]> <token>',
    text: 'Backend and plugin token at once. The key icon in the top bar creates the token and shows this command ready to copy.',
  },
  {
    cmd: '.vdel connect',
    text: 'Connects again with the stored backend and token, e.g. after another EuroScope of yours took over the connection.',
  },
  { cmd: '.vdel token <token>', text: 'Only the plugin token, which ties the plugin to your login.' },
  { cmd: '.vdel server <ws(s)://host[:port]>', text: 'Only the backend to connect to. Default ws://localhost:8080 (local test).' },
  {
    cmd: '.vdel airport <ICAO> | auto',
    text: 'Airport to serve. auto: from your callsign (EDDK_DEL), else the first active departure runway.',
  },
  {
    cmd: '.vdel vsid [<folder> | auto]',
    text: 'Sends the vSID airport configs and the VFPC Sid.json again; with a folder uses that vSID folder (vsid/vSID Airportconfig).',
  },
  { cmd: '.vdel grp [<file> | auto]', text: 'Sends the GRP stands again (GRpluginStands.txt), for the apron frequency.' },
  {
    cmd: '.vdel hoppie <logon code>',
    text: 'Your Hoppie logon code for datalink clearances (DCL); also in the DCL popup of the top bar.',
  },
  {
    cmd: '.vdel dcl on | off',
    text: 'DCL station on / off, also with DCL in the top bar; only with a PDC text for the airport (admin area, else TopSkyCPDLC.txt). Not together with TopSky’s DCL on the same station.',
  },
  { cmd: '.vdel dcl station <ICAO>', text: 'Hoppie station name, default the airport.' },
  { cmd: '.vdel readonly on | off', text: 'Blocks every write to EuroScope (observer stays read-only anyway).' },
  {
    cmd: '.vdel gnd',
    text: 'Diagnosis: lists each flight with ground state, position and why it is (not) in the list; toggles logging of Ground Radar broadcasts.',
  },
];

export const STEPS = [
  'Put vDEL.dll into a folder vDEL next to the vSID and GRP folders of your sector package (Plugins\\vDEL). Then vSID configs and GRP stands are found on their own.',
  'Load it in EuroScope (OTHER SET → Plug-ins) before opening the ground radar ASR and before vSID (so vSID requests reach the REQ column), and allow it under “Allowed to draw on types” for “Ground Radar display” – needed for clearance flag, CCAMS/TopSky and CDM functions.',
  'In the web UI click the key icon and create a token. Type the shown command (.vdel connect) into EuroScope, then save the EuroScope settings, so server and token stay.',
  'The top bar shows EuroScope connected. READ-ONLY means you are not logged in as delivery of the airport (EDDF_DEL); point at it for the reason.',
];

export const OPTIONAL =
  'Optional in EuroScope: CCAMS or TopSky (squawks), CDM plugin (TOBT/TSAT, CDM menu M), Ground Radar plugin (ground states, stands), vSID folder (SID rules), VFPC Sid.json (flight plan check), Hoppie logon (DCL), TopSkyCPDLC.txt (PDC text when the admin area has none).';

export const LEGEND: { status: Status; text: string }[] = [
  { status: 'nosid', text: 'No rule matches – pick a SID by hand' },
  { status: 'todo', text: 'Suggestion (amber) not in EuroScope yet' },
  { status: 'ready', text: 'SID and climb set, clearance missing' },
  { status: 'cleared', text: 'Clearance given: “Cleared, awaiting start-up”, after start-up “Start-up given”' },
  { status: 'vfr', text: 'VFR, no SID' },
];
