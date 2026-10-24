// Stands in for EuroScope + DeliveryPlugin: replays the EDDF scenario of 2026-10-24 and executes commands on it.
// node scripts/fake-plugin.js [port]
const WebSocket = require('ws');
const eddf = require('../../docs/eddf.json').EDDF;

const port = process.argv[2] || process.env.PORT || 8080;

// SID numbers seen in the ES sector file; everything else gets a made-up 1.
const knownNumbers = { CINDYS: 8, ANEKIL: 3, MARUNM: 9, MARUNF: 8, OBOKAM: 4, OBOKAG: 6, SOBRAL: 3, SULUSS: 7, TOBAKM: 9, FKSB: 2 };
const sids = [];
for (const [base, sid] of Object.entries(eddf.sids)) {
  if (typeof sid !== 'object') continue;
  for (const [desig, d] of Object.entries(sid)) {
    if (!/^[A-Z]$/.test(desig)) continue;
    const rwys = new Set(Object.values(d).filter((v) => v && v.rwy).flatMap((v) => v.rwy.split(',')));
    for (const rwy of rwys) sids.push({ name: `${base}${knownNumbers[base + desig] ?? 1}${desig}`, rwy });
  }
}

const icao = (type, wtc, equip = 'SDE2E3FGILORWXY/HB1') => `${type}/${wtc}-${equip}`;
const f = (callsign, dest, type, wtc, engines, engineType, route, sid, rwy, lat, lon, extra = {}) => ({
  callsign, planType: 'I', origin: 'EDDF', dest, acftType: type, wtc, engineCount: engines, engineType,
  capabilities: '', acftInfo: icao(type, wtc), route, sid, rwy, squawk: '', clearedAlt: 0, rfl: 35000,
  cleared: false, groundState: '', position: { lat, lon }, ...extra,
});

const flights = [
  f('DEFRA', 'ZZZZ', 'C172', 'L', 1, 'P', 'VFR', '', '', 50.0226, 8.5319, { planType: 'V', acftInfo: 'C172/L-VGD/C', squawk: '7000', rfl: 1500 }),
  f('BOX412', 'KJFK', 'B77L', 'H', 2, 'J', 'OBOKA Z29 TORNU BREDA GALSO Q63 ICTAM L179 SAWPE', 'OBOKA4M', '25C', 50.0369, 8.5266),
  f('ADN34A', 'LEAL', 'LJ60', 'M', 2, 'J', 'SOBRA Y180 DIK UN857 DISAK DIRMO GUERE', 'SOBRA3L', '18', 50.0222, 8.5336),
  f('KAL530', 'RKSI', 'B748', 'H', 4, 'J', 'CINDY Z74 LAMPU NOMBO Y161 RIDAR UZ98', 'CINDY8S', '18', 50.0295, 8.5686),
  f('DLH5MV', 'ESGG', 'A320', 'M', 2, 'J', 'MARUN Y150 TOLGI ELKIM MAKEL N851 GESKA', 'MARUN9M', '25C', 50.0385, 8.5469),
  f('LOT3CG', 'EPWA', 'E190', 'M', 2, 'J', 'TOBAK N858 FEDZA Y172 MAG L986 KOSIX', 'TOBAK9M', '25C', 50.0446, 8.5643),
  f('UAL961', 'KEWR', 'B78X', 'H', 2, 'J', 'OBOKA Z29 TORNU BREDA GALSO Q63 ERING', 'OBOKA4M', '25C', 50.046, 8.568),
  f('DLH492', 'CYVR', 'B789', 'H', 2, 'J', 'MARUN Y152 ARPEG Z850 ABILU RORUS OMIMA', 'MARUN9M', '25C', 50.0464, 8.5727),
  f('DLH216', 'EDDC', 'A319', 'M', 2, 'J', 'SULUS L984 KULOK Z715 ABKIS Q240 DRN', 'SULUS7S', '18', 50.048, 8.5835),
  f('DLH630', 'OMDB', 'A388', 'J', 4, 'J', 'CINDY Z74 LAMPU NOMBO Y161 RIDAR UZ98 MIQ', 'CINDY8S', '18', 50.046, 8.5708),
  f('DLH4HK', 'EKCH', 'A320', 'M', 2, 'J', 'MARUN Y150 TOLGI SAS MAKEL N851 GESKA', 'MARUN9M', '25C', 50.0481, 8.5705),
  f('DLH33A', 'LEVC', 'A320', 'M', 2, 'J', 'ANEKI Y163 HERBI Y164 MOPAN LUTIX BENOT', 'ANEKI3L', '18', 50.0505, 8.591),
  f('DLH900', 'EGLL', 'A21N', 'M', 2, 'J', 'SOBRA Y180 BITBU Y181 DEMUL DENUT L608 LOGAN', 'SOBRA3L', '18', 50.0469, 8.5668,
    { squawk: '2551', clearedAlt: 4000, cleared: true }),
  f('DLH8EE', 'EDDM', 'A320', 'M', 2, 'J', 'CINDY Z74 HAREM T104 ROKIL ROKI1B', 'CINDY8S', '18', 50.05, 8.5741,
    { squawk: '1000', clearedAlt: 4000, cleared: true }),
  f('DLH760', 'VIDP', 'B744', 'H', 4, 'J', 'SULUS Z650 VEMUT PEPIK PATAK ADUKU DINRO', 'SULUS7S', '18', 50.0464, 8.5595),
  f('ITY407', 'LIRF', 'A320', 'M', 2, 'J', 'ANEKI Y163 NATOR TRA RIPUS GERSA SOSON', 'ANEKI3L', '18', 50.0493, 8.5893),
  f('DLH6LY', 'EDDN', 'A319', 'M', 2, 'J', 'CINDY Z74 HAREM T104 DKB N869 LETKU', 'CINDY8S', '18', 50.0492, 8.5886),
  f('NOR123', 'ENGM', 'B738', 'M', 2, 'J', 'MARUN Y150 TOLGI SAS', 'MARUN9M', '25C', 50.0402, 8.5501,
    { acftInfo: 'B738/M-SDFGHY/S', capabilities: '' }), // no PBN: non-RNAV case
];

// EOBTs from now on in 3-minute steps, deliberately not in callsign order.
const order = [7, 2, 11, 0, 15, 4, 9, 13, 1, 16, 6, 3, 17, 10, 5, 12, 8, 14];
const now = new Date();
flights.forEach((fp, i) => {
  const t = new Date(now.getTime() + (order[i] * 3 - 6) * 60_000);
  fp.eobt = `${String(t.getUTCHours()).padStart(2, '0')}${String(t.getUTCMinutes()).padStart(2, '0')}`;
});

// CDM plugin annotation 0 (ASRT/TSAC/TOBT/TSAT/TTOT/deIce/ecfmpId/manualCtot/CTOC/setBy) for all IFR flights but one:
// TOBT = EOBT, TSAT a few minutes later; one flight ready (ASRT), one with a CTOT.
const hhmm = (t) => `${String(t.getUTCHours()).padStart(2, '0')}${String(t.getUTCMinutes()).padStart(2, '0')}`;
flights.forEach((fp, i) => {
  if (fp.planType === 'V' || fp.callsign === 'NOR123') return;
  const tobt = new Date(now.getTime() + (order[i] * 3 - 6) * 60_000);
  const tsat = new Date(tobt.getTime() + (i % 4) * 60_000);
  const ttot = new Date(tsat.getTime() + 15 * 60_000);
  const asrt = fp.callsign === 'BOX412' ? hhmm(now) : '';
  const ctot = fp.callsign === 'DLH492' ? hhmm(new Date(ttot.getTime() + 20 * 60_000)) : '';
  fp.cdm = `${asrt}//${hhmm(tobt)}/${hhmm(tsat)}/${hhmm(ttot)}///${ctot}//`;
});

const runways = { dep: ['25C', '18'], arr: ['25R', '25L'] };
// READONLY=1 plays an observer connection: the plugin refuses every command.
const readOnly = process.env.READONLY === '1';
const readOnlyReason = readOnly ? 'read-only: not connected as controller (observer)' : '';
const snapshot = () => JSON.stringify({ type: 'snapshot', airport: 'EDDF', runways, readOnly, readOnlyReason, flights });

let code = 0o2501;
function nextCode() {
  const used = new Set(flights.map((x) => x.squawk));
  while (used.has(code.toString(8))) code++;
  return (code++).toString(8);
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
    case 'setSquawk': fp.squawk = cmd.value; return;
    case 'setClearedAlt': fp.clearedAlt = Number(cmd.value); return;
    case 'setCleared': fp.cleared = cmd.value !== '0'; return;
    case 'assignSquawk': fp.squawk = cmd.value === 'vfr' ? '7000' : nextCode(); return; // pretends to be CCAMS
    default: return `unknown action ${cmd.action}`;
  }
}

function connect() {
  const ws = new WebSocket(`ws://localhost:${port}/plugin`);
  let timer;
  ws.on('open', () => {
    console.log('connected');
    ws.send(JSON.stringify({ type: 'hello', airport: 'EDDF', version: 'fake', squawkProviders: ['ccams'] }));
    ws.send(JSON.stringify({ type: 'sids', airport: 'EDDF', sids }));
    ws.send(snapshot());
    timer = setInterval(() => ws.send(snapshot()), 5000);
  });
  ws.on('message', (m) => {
    const cmd = JSON.parse(m.toString());
    const error = execute(cmd);
    console.log(cmd.callsign, cmd.action, cmd.value, error ? `-> ${error}` : '-> ok');
    ws.send(JSON.stringify({ type: 'result', id: cmd.id, ok: !error, ...(error && { error }) }));
    setTimeout(() => ws.send(snapshot()), 300); // ES reflects changes a moment later
  });
  ws.on('close', () => { clearInterval(timer); setTimeout(connect, 2000); });
  ws.on('error', () => {});
}
connect();
