// Stands in for EuroScope + DeliveryPlugin: replays the EDDF scenario of 2026-10-24 and executes commands on it.
// node scripts/fake-plugin.js [port]   TOKEN=<plugin token> (default dev-1000001, accepted with DEV_LOGIN=1), CALLSIGN=EDDF_DEL, VERSION=<plugin version> (default: the one in DeliveryPlugin.cpp)
// VSID_DIR=<vSID airport config folder> [VSID_AIRCRAFT=<ICAO_Aircraft.json>] sends them like plugin 0.13
// CDM_VERSION=<CDM plugin version> (default 2.32b, "" = CDM not recognised), VSID_VERSION=<vSID version> (default 0.16.0),
// VSID_FIRST=1 reports vSID as loaded before the plugin
// NO_HOPPIE=1 starts without a Hoppie logon code and with DCL off; HOPPIE_BUSY=1 starts with DCL off and the station
// online elsewhere (plugin 0.30), it frees up once DCL is switched on here
// GRP_STANDS=<GRpluginStands.txt> sends the EDDF stands like plugin 0.14 and parks every flight on one of them
// TURNAROUND=<seconds> lets DLH77T file its next flight after landing that long after the start: on block, still with the
// clearance flag of the previous flight (the backend takes it back, but only from 2 min after connecting on)
const WebSocket = require('ws');
const fs = require('node:fs');
const path = require('node:path');
const eddf = require('../fixtures/eddf.json').EDDF;

const port = process.argv[2] || process.env.PORT || 8080;

// SID numbers seen in the ES sector file; everything else gets a made-up 1.
const knownNumbers = { CINDYS: 8, ANEKIL: 3, MARUNM: 9, MARUNF: 8, OBOKAM: 4, OBOKAG: 6, SOBRAL: 3, SULUSS: 7, TOBAKM: 9, FKSB: 2 };
const sids = [];
for (const [base, sid] of Object.entries(eddf.sids)) {
  if (typeof sid !== 'object') continue;
  for (const [desig, d] of Object.entries(sid)) {
    if (!/^[A-Z]$/.test(desig)) continue;
    const rwys = new Set(
      Object.values(d)
        .filter((v) => v?.rwy)
        .flatMap((v) => v.rwy.split(',')),
    );
    for (const rwy of rwys) sids.push({ name: `${base}${knownNumbers[base + desig] ?? 1}${desig}`, rwy });
  }
}

const icao = (type, wtc, equip = 'SDE2E3FGILORWXY/HB1') => `${type}/${wtc}-${equip}`;
const f = (callsign, dest, type, wtc, engines, engineType, route, sid, rwy, lat, lon, extra = {}) => ({
  callsign,
  planType: 'I',
  origin: 'EDDF',
  dest,
  acftType: type,
  wtc,
  engineCount: engines,
  engineType,
  capabilities: '',
  acftInfo: icao(type, wtc),
  route,
  sid,
  rwy,
  squawk: '',
  clearedAlt: 0,
  rfl: 35000,
  cleared: false,
  groundState: '',
  position: { lat, lon },
  // flight plan dialog fields, like plugin 0.24
  alternate: '',
  remarks: 'PBN/A1B1C1D1 /V/',
  tas: 450,
  enroute: '0130',
  endurance: '0300',
  ...extra,
});

const flights = [
  f('DEFRA', 'ZZZZ', 'C172', 'L', 1, 'P', 'VFR', '', '', 50.0226, 8.5319, {
    planType: 'V',
    acftInfo: 'C172/L-VGD/C',
    squawk: '7000',
    rfl: 1500,
  }),
  f('BOX412', 'KJFK', 'B77L', 'H', 2, 'J', 'OBOKA Z29 TORNU BREDA GALSO Q63 ICTAM L179 SAWPE', 'OBOKA4M', '25C', 50.0369, 8.5266),
  f('ADN34A', 'LEAL', 'LJ60', 'M', 2, 'J', 'SOBRA Y180 DIK UN857 DISAK DIRMO GUERE', 'SOBRA3L', '18', 50.0222, 8.5336),
  f('KAL530', 'RKSI', 'B748', 'H', 4, 'J', 'CINDY Z74 LAMPU NOMBO Y161 RIDAR UZ98', 'CINDY8S', '18', 50.0295, 8.5686),
  // open vSID clearance requests, 6 and 1 min old: REQ shows C1 (red) and C2
  f('DLH5MV', 'ESGG', 'A320', 'M', 2, 'J', 'MARUN Y150 TOLGI ELKIM MAKEL N851 GESKA', 'MARUN9M', '25C', 50.0385, 8.5469, {
    vsidReq: { type: 'clearance', since: Math.floor(Date.now() / 1000) - 360 },
  }),
  f('LOT3CG', 'EPWA', 'E190', 'M', 2, 'J', 'TOBAK N858 FEDZA Y172 MAG L986 KOSIX', 'TOBAK9M', '25C', 50.0446, 8.5643, {
    vsidReq: { type: 'clearance', since: Math.floor(Date.now() / 1000) - 60 },
  }),
  f('UAL961', 'KEWR', 'B78X', 'H', 2, 'J', 'OBOKA Z29 TORNU BREDA GALSO Q63 ERING', 'OBOKA4M', '25C', 50.046, 8.568, { commType: 'T' }), // text only: dialog offers the text clearance
  f('DLH492', 'CYVR', 'B789', 'H', 2, 'J', 'MARUN Y152 ARPEG Z850 ABILU RORUS OMIMA', 'MARUN9M', '25C', 50.0464, 8.5727),
  f('DLH216', 'EDDC', 'A319', 'M', 2, 'J', 'SULUS L984 KULOK Z715 ABKIS Q240 DRN', 'SULUS7S', '18', 50.048, 8.5835),
  f('DLH630', 'OMDB', 'A388', 'J', 4, 'J', 'CINDY Z74 LAMPU NOMBO Y161 RIDAR UZ98 MIQ', 'CINDY8S', '18', 50.046, 8.5708),
  f('DLH4HK', 'EKCH', 'A320', 'M', 2, 'J', 'MARUN Y150 TOLGI SAS MAKEL N851 GESKA', 'MARUN9M', '25C', 50.0481, 8.5705),
  f('DLH33A', 'LEVC', 'A320', 'M', 2, 'J', 'ANEKI Y163 HERBI Y164 MOPAN LUTIX BENOT', 'ANEKI3L', '18', 50.0505, 8.591),
  f('DLH900', 'EGLL', 'A21N', 'M', 2, 'J', 'SOBRA Y180 BITBU Y181 DEMUL DENUT L608 LOGAN', 'SOBRA3L', '18', 50.0469, 8.5668, {
    squawk: '2551',
    transponder: '2000', // pilot has not set the code yet: SQK shows "!"
    clearedAlt: 4000,
    cleared: true,
  }),
  f('DLH8EE', 'EDDM', 'A320', 'M', 2, 'J', 'CINDY Z74 HAREM T104 ROKIL ROKI1B', 'CINDY8S', '18', 50.05, 8.5741, {
    squawk: '1000',
    transponder: '1000',
    groundState: 'PARK', // on block after a previous flight: still waits for start-up
    clearedAlt: 4000,
    cleared: true,
  }),
  f('DLH760', 'VIDP', 'B744', 'H', 4, 'J', 'SULUS Z650 VEMUT PEPIK PATAK ADUKU DINRO', 'SULUS7S', '18', 50.0464, 8.5595),
  f('ITY407', 'LIRF', 'A320', 'M', 2, 'J', 'ANEKI Y163 NATOR TRA RIPUS GERSA SOSON', 'ANEKI3L', '18', 50.0493, 8.5893),
  f('DLH6LY', 'EDDN', 'A319', 'M', 2, 'J', 'CINDY Z74 HAREM T104 DKB N869 LETKU', 'CINDY8S', '18', 50.0492, 8.5886),
  f('NOR123', 'ENGM', 'B738', 'M', 2, 'J', 'MARUN Y150 TOLGI SAS', 'MARUN9M', '25C', 50.0402, 8.5501, {
    acftInfo: 'B738/M-SDFGHY/S',
    capabilities: '',
  }), // no PBN: non-RNAV case
];

// EOBTs from now on in 3-minute steps, deliberately not in callsign order.
const order = [7, 2, 11, 0, 15, 4, 9, 13, 1, 16, 6, 3, 17, 10, 5, 12, 8, 14];
const now = new Date();
flights.forEach((fp, i) => {
  const t = new Date(now.getTime() + (order[i] * 3 - 6) * 60_000);
  fp.eobt = `${String(t.getUTCHours()).padStart(2, '0')}${String(t.getUTCMinutes()).padStart(2, '0')}`;
});

// CDM plugin annotation 0 (ASRT/TSAC/TOBT/TSAT/TTOT/deIce/ecfmpId/manualCtot/CTOC/setBy) for all IFR flights but one:
// TOBT = EOBT, TSAT a few minutes later; one flight ready (ASRT), one with a CTOT, one with de-icing on stand,
// one TSAT long expired; TOBT set by the pilot, ATC or nobody in turn.
const hhmm = (t) => `${String(t.getUTCHours()).padStart(2, '0')}${String(t.getUTCMinutes()).padStart(2, '0')}`;
flights.forEach((fp, i) => {
  if (fp.planType === 'V' || fp.callsign === 'NOR123') return;
  const tobt = new Date(now.getTime() + (fp.callsign === 'DLH216' ? -20 : order[i] * 3 - 6) * 60_000);
  const deIce = fp.callsign === 'DLH760' ? 'STND' : '';
  const tsat = new Date(tobt.getTime() + (i % 4) * 60_000);
  const ttot = new Date(tsat.getTime() + 15 * 60_000);
  const asrt = fp.callsign === 'BOX412' ? hhmm(now) : '';
  const ctot = fp.callsign === 'DLH492' ? hhmm(new Date(ttot.getTime() + 20 * 60_000)) : '';
  fp.cdm = `${asrt}//${hhmm(tobt)}/${hhmm(tsat)}/${hhmm(ttot)}/${deIce}//${ctot}//${['P', 'A', ''][i % 3]}`;
});

const runways = { dep: ['25C', '18'], arr: ['25R', '25L'] };
// READONLY=1 plays an observer connection: the plugin refuses every command.
const readOnly = process.env.READONLY === '1';
const readOnlyReason = readOnly ? 'read-only: not connected as controller (observer)' : '';
// NO_HOPPIE=1: no Hoppie logon code yet, DCL off (plugin 0.28 takes both from the web UI)
const noHoppie = process.env.NO_HOPPIE === '1';
const hoppieBusy = process.env.HOPPIE_BUSY === '1';
const datalink = {
  station: 'EDDF',
  enabled: !noHoppie && !hoppieBusy,
  status: noHoppie ? 'no logon code (.delivery hoppie <code>)' : hoppieBusy ? 'off' : 'online',
  logon: !noHoppie,
  busy: hoppieBusy,
};
let dclBlocked = '';
// like plugin 0.19: primary frequencies of all controllers ES sees; ONLINE=121.855,121.705 to staff aprons
const online = (process.env.ONLINE ?? '').split(',').filter(Boolean);
const snapshot = () =>
  JSON.stringify({ type: 'snapshot', airport: 'EDDF', runways, readOnly, readOnlyReason, frequency: '121.900', online, datalink, flights });

// Fake Hoppie pilots: DCL requests a few seconds after connecting (classic and ARINC format);
// a CPDLC clearance is answered with WILCO, a telex clearance with CDA (except UAL961: UNABLE).
const DCL_REQUESTS = [
  ['KAL530', 'REQUEST PREDEP CLEARANCE KAL530 B748 TO RKSI AT EDDF STAND F232 ATIS K'],
  ['DLH4HK', 'RCD 000\r\nDLH4HK-EDDF-GATE A26-EKCH\r\nATIS K\r\n-TYP/A320\r\n-RMK/READY IN 5'],
  ['UAL961', 'REQUEST PREDEP CLEARANCE UAL961 B78X TO KEWR AT EDDF STAND V159 ATIS K'],
];
const hoppie = (from, type, packet) => JSON.stringify({ type: 'hoppie', raw: `ok {${from} ${type} {${packet}}}` });
function pilotAnswer(ws, cmd) {
  const cld = cmd.value.includes('CLD ');
  if (!cld) return;
  const cpdlc = /^\/data2\/(\d+)\//.exec(cmd.value);
  const send = (packet, ms) => setTimeout(() => ws.readyState === WebSocket.OPEN && ws.send(packet), ms);
  if (!cpdlc) return send(hoppie(cmd.callsign, 'telex', `CDA${cmd.value.slice(3).split('\r\n')[0]}`), 3000);
  // UAL961 refuses, DLH4HK first asks to stand by, everyone else says WILCO
  const reply = (word) => hoppie(cmd.callsign, 'cpdlc', `/data2/90/${cpdlc[1]}/N/${word}`);
  if (cmd.callsign === 'DLH4HK') send(reply('STANDBY'), 3000);
  send(reply(cmd.callsign === 'UAL961' ? 'UNABLE' : 'WILCO'), cmd.callsign === 'DLH4HK' ? 15000 : 3000);
}

let code = 0o2501;
function nextCode() {
  const used = new Set(flights.map((x) => x.squawk));
  while (used.has(code.toString(8))) code++;
  return (code++).toString(8);
}

// like plugin 0.28: the DCL switch and logon code of the web UI; the code is not printed
function datalinkSetting(cmd) {
  if (cmd.action === 'hoppieLogon') {
    datalink.logon = true;
    cmd.value = '***';
  } else if (cmd.value === 'on' && dclBlocked) return `DCL not available: ${dclBlocked}`;
  else datalink.enabled = cmd.value === 'on';
  if (datalink.enabled) datalink.busy = false;
  datalink.status = !datalink.logon ? 'no logon code (.delivery hoppie <code>)' : datalink.enabled ? 'online' : 'off';
}

function execute(cmd) {
  if (readOnly) return readOnlyReason;
  const fp = flights.find((x) => x.callsign === cmd.callsign);
  if (!fp) return 'unknown callsign';
  switch (cmd.action) {
    case 'setRoute': {
      fp.route = cmd.value;
      const m = /^([A-Z]{2,5}\d[A-Z])\/(\d{2}[LCR]?)\b/.exec(cmd.value);
      if (m) [, fp.sid, fp.rwy] = m;
      return;
    }
    case 'setSquawk':
      fp.squawk = cmd.value;
      return;
    case 'setClearedAlt':
      fp.clearedAlt = Number(cmd.value);
      return;
    case 'setCleared':
      fp.cleared = cmd.value !== '0';
      return;
    case 'hoppieSend':
      return; // answered by pilotAnswer
    case 'setGroundState':
      fp.groundState = { STUP: 'ST-UP', NSTS: '' }[cmd.value] ?? cmd.value;
      return;
    case 'setScratchpad': {
      fp.scratchpad = cmd.value;
      // like the plugin: a vSID request broadcast is remembered, "No Req" ends it
      const req = /\.vsid_req_([^/]+)\/(\d+)/i.exec(cmd.value);
      if (req) fp.vsidReq = req[1].toLowerCase() === 'no req' ? undefined : { type: req[1].toLowerCase(), since: Number(req[2]) };
      return;
    }
    case 'assignSquawk':
      fp.squawk = cmd.value === 'vfr' ? '7000' : nextCode();
      return; // pretends to be CCAMS
    case 'cdm':
      return; // the CDM plugin gives no feedback either
    case 'setFlightPlan': {
      const at = cmd.value.indexOf(':');
      const field = cmd.value.slice(0, at);
      const value = cmd.value.slice(at + 1);
      fp[field] = field === 'rfl' || field === 'tas' ? Number(value) : value;
      return;
    }
    default:
      return `unknown action ${cmd.action}`;
  }
}

// The plugin sends file bytes with each non-ASCII byte escaped on its own, i.e. as latin1 text.
const asPluginText = (file) => fs.readFileSync(file).toString('latin1');
function vsidMessage(dir, aircraft) {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((name) => ({ name, content: asPluginText(path.join(dir, name)) }));
  const rnavList = aircraft && path.join(path.dirname(aircraft), 'RNAV_List.json');
  return {
    type: 'vsid',
    path: dir,
    files,
    aircraft: aircraft ? asPluginText(aircraft) : '',
    rnavList: rnavList && fs.existsSync(rnavList) ? asPluginText(rnavList) : '',
    error: '',
    // like plugin 0.27: the vSID plugin in ES (VSID_VERSION, VSID_FIRST=1 for a wrong load order)
    loaded: true,
    version: process.env.VSID_VERSION ?? '0.16.0',
    loadedFirst: process.env.VSID_FIRST === '1',
  };
}

// "N050.02.56.972" -> degrees
const coord = (c) => {
  const [, h, d, m, sec, ms] = /^([NSEW])(\d{3})\.(\d{2})\.(\d{2})\.(\d{3})$/.exec(c);
  const v = +d + +m / 60 + (+sec + +ms / 1000) / 3600;
  return h === 'S' || h === 'W' ? -v : v;
};
// like plugin 0.14: the EDDF STAND lines plus the COORD lines of polygon stands
const standLines = [];
const standPositions = []; // centre of each stand, to park the flights on
let own = false;
for (const line of process.env.GRP_STANDS ? fs.readFileSync(process.env.GRP_STANDS, 'latin1').split(/\r?\n/) : []) {
  const p = line.split(':');
  if (p[0] === 'STAND') {
    own = p[1] === 'EDDF';
    if (!own) continue;
    standLines.push(line);
    standPositions.push(p.length >= 6 ? { lat: coord(p[3]), lon: coord(p[4]) } : { coords: [] });
  } else if (own && p[0] === 'COORD') {
    standLines.push(line);
    standPositions[standPositions.length - 1].coords?.push({ lat: coord(p[1]), lon: coord(p[2]) });
  }
}
const centre = (s) =>
  s.coords
    ? { lat: s.coords.reduce((a, c) => a + c.lat, 0) / s.coords.length, lon: s.coords.reduce((a, c) => a + c.lon, 0) / s.coords.length }
    : s;
// every 7th stand, so the flights spread over the aprons
flights.forEach((fl, i) => {
  if (standPositions.length) fl.position = centre(standPositions[(i * 7) % standPositions.length]);
});

function connect() {
  const ws = new WebSocket(`ws://localhost:${port}/plugin`, { headers: { Authorization: `Bearer ${process.env.TOKEN ?? 'dev-1000001'}` } });
  let timer;
  ws.on('open', () => {
    console.log('connected');
    ws.send(
      JSON.stringify({
        type: 'hello',
        airport: 'EDDF',
        version:
          process.env.VERSION ??
          /VERSION = "([^"]+)"/.exec(fs.readFileSync(path.join(__dirname, '../../plugin/DeliveryPlugin.cpp'), 'utf8'))[1],
        squawkProviders: ['ccams'],
        callsign: process.env.CALLSIGN ?? 'EDDF_DEL',
      }),
    );
    if (process.env.VSID_DIR) ws.send(JSON.stringify(vsidMessage(process.env.VSID_DIR, process.env.VSID_AIRCRAFT)));
    if (standLines.length)
      ws.send(JSON.stringify({ type: 'stands', path: process.env.GRP_STANDS, content: standLines.join('\n'), error: '' }));
    ws.send(JSON.stringify({ type: 'sids', airport: 'EDDF', sids }));
    // like plugin 0.27: CDMconfig.xml of the CDM plugin, for silent start-up requests, and the CDM plugin's version (CDM_VERSION)
    const cdmXml =
      '<CDM><StartupFrequencies><Airport icao="EDDF"><Frequency value="121.855" /><Frequency value="121.955" /></Airport></StartupFrequencies></CDM>';
    ws.send(
      JSON.stringify({ type: 'cdmConfig', path: 'CDMconfig.xml', content: cdmXml, error: '', version: process.env.CDM_VERSION ?? '2.32b' }),
    );
    // like plugin 0.29: VFPC's Sid.json (VFPC=<file>, default the test fixture)
    const vfpcFile = process.env.VFPC ?? path.join(__dirname, '../fixtures/vfpc-sid.json');
    ws.send(JSON.stringify({ type: 'vfpc', path: vfpcFile, content: fs.readFileSync(vfpcFile, 'latin1'), error: '' }));
    // like plugin 0.26: ES's ICAO_Airlines.txt / ICAO_Airports.txt (Windows-1252, one char per byte)
    ws.send(
      JSON.stringify({
        type: 'icao',
        path: 'ICAO',
        airlines:
          'DLH\tLufthansa - Germany\tLUFTHANSA\r\nBAW\tBritish Airways - United Kingdom\tSPEEDBIRD\r\nKAL\tKorean Air - Korea\tKOREANAIR\r\n',
        airports: 'EDDM\tMünchen\tGermany\r\nEGLL\tLondon Heathrow\tUnited Kingdom\r\nKJFK\tNew York John F. Kennedy Inter\t USA - NY\r\n',
        error: '',
      }),
    );
    ws.send(snapshot());
    timer = setInterval(() => ws.send(snapshot()), 5000);
    DCL_REQUESTS.forEach(([cs, packet], i) =>
      setTimeout(() => ws.readyState === WebSocket.OPEN && ws.send(hoppie(cs, 'telex', packet)), 4000 + i * 1500),
    );
  });
  ws.on('message', (m) => {
    const cmd = JSON.parse(m.toString());
    // like plugin 0.23: no result, only the log line
    if (cmd.action === 'dclAllowed') {
      dclBlocked = cmd.value;
      if (dclBlocked) datalink.enabled = false;
      return console.log(cmd.value ? `DCL not available: ${cmd.value}` : 'DCL available');
    }
    const error = ['dcl', 'hoppieLogon'].includes(cmd.action) ? datalinkSetting(cmd) : execute(cmd);
    if (!error && cmd.action === 'hoppieSend') pilotAnswer(ws, cmd);
    console.log(cmd.callsign, cmd.action, cmd.value, error ? `-> ${error}` : '-> ok');
    ws.send(JSON.stringify({ type: 'result', id: cmd.id, ok: !error, ...(error && { error }) }));
    setTimeout(() => ws.send(snapshot()), 300); // ES reflects changes a moment later
  });
  ws.on('close', () => {
    clearInterval(timer);
    setTimeout(connect, 2000);
  });
  ws.on('error', () => {});
}
if (process.env.TURNAROUND)
  setTimeout(() => {
    const left = { eobt: hhmm(new Date(Date.now() + 40 * 60_000)), squawk: '3321', groundState: 'PARK', clearedAlt: 4000, cleared: true };
    flights.push(f('DLH77T', 'EDDM', 'A320', 'M', 2, 'J', 'CINDY Z74 HAREM T104 ROKIL ROKI1B', '', '18', 50.05, 8.575, left));
  }, Number(process.env.TURNAROUND) * 1000);
connect();
