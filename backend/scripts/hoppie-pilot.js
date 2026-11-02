// Plays a pilot on the real Hoppie network to test the plugin's DCL end to end: sends a predep clearance
// request to the station, waits for the clearance (CLD) and answers it.
//
//   HOPPIE_LOGON=<your logon code> node scripts/hoppie-pilot.js <callsign> [options]
//     --station DLVT       station the plugin runs (".delivery dcl station DLVT"); default DLVT, not EDDF,
//                          so a real EDDF delivery online on VATSIM keeps its messages
//     --format classic     classic request (CPDLC replies, WILCO) or arinc (telex replies, CDA readback)
//     --answer wilco       wilco or unable (unable is sent as UNABLE for classic, no readback for arinc)
//     --dest EDDM --type A320 --stand V155 --atis K --rmk "READY IN 5"
//
// The callsign needs a flight plan from EDDF in ES (e.g. a scenario aircraft), otherwise the answer is
// "FLIGHT PLAN NOT HELD". Stops 60 s after answering the clearance (to show the confirmation), or after 10 min.
// HOPPIE_URL and HOPPIE_POLL_MS are for a local mock only.
const url = process.env.HOPPIE_URL || 'https://www.hoppie.nl/acars/system/connect.html';
const pollMs = Number(process.env.HOPPIE_POLL_MS) || 20_000;
const logon = process.env.HOPPIE_LOGON;
const [callsign, ...rest] = process.argv.slice(2);
if (!logon || !callsign) {
  console.error(
    'usage: HOPPIE_LOGON=<code> node scripts/hoppie-pilot.js <callsign> [--station DLVT] [--format classic|arinc] [--answer wilco|unable]',
  );
  process.exit(1);
}
const opt = { station: 'DLVT', format: 'classic', answer: 'wilco', dest: 'EDDM', type: 'A320', stand: 'V155', atis: 'K', rmk: '' };
for (let i = 0; i < rest.length; i += 2) opt[rest[i].replace(/^--/, '')] = rest[i + 1];
const cs = callsign.toUpperCase();
const station = opt.station.toUpperCase();

async function hoppie(to, type, packet = '') {
  const body = new URLSearchParams({ logon, from: cs, to, type, packet });
  const res = await fetch(url, { method: 'POST', body, signal: AbortSignal.timeout(15_000) });
  const text = (await res.text()).trim();
  if (!text.startsWith('ok')) throw new Error(`Hoppie: ${text}`);
  return text;
}

const messages = (raw) =>
  [...raw.matchAll(/\{(?:\d+\s+)?(\S+)\s+(\S+)\s+\{([^}]*)\}\}/g)].map(([, from, type, packet]) => ({ from, type, packet }));

async function main() {
  const request =
    opt.format === 'arinc'
      ? `RCD 000\r\n${cs}-EDDF-GATE ${opt.stand}-${opt.dest}\r\nATIS ${opt.atis}\r\n-TYP/${opt.type}${opt.rmk ? `\r\n-RMK/${opt.rmk}` : ''}`
      : `REQUEST PREDEP CLEARANCE ${cs} ${opt.type} TO ${opt.dest} AT EDDF STAND ${opt.stand} ATIS ${opt.atis}${opt.rmk ? ` ${opt.rmk}` : ''}`;
  await hoppie(station, 'telex', request);
  console.log(`${cs} -> ${station}: ${request.replace(/\r\n/g, ' / ')}`);

  // Hoppie allows ~20 s polls while a reply is expected; the plugin itself polls every 45-75 s.
  let until = Date.now() + 10 * 60_000;
  let msgId = 50;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, pollMs));
    for (const m of messages(await hoppie('SERVER', 'poll'))) {
      console.log(`${m.from} -> ${cs} [${m.type}]: ${m.packet.replace(/\r\n/g, ' / ')}`);
      if (!/\bCLD \d{4}/.test(m.packet)) continue;
      until = Math.min(until, Date.now() + 3 * pollMs);
      if (m.type === 'cpdlc') {
        const min = /^\/data2\/(\d+)\//.exec(m.packet)?.[1];
        const reply = `/data2/${++msgId}/${min}/N/${opt.answer === 'unable' ? 'UNABLE' : 'WILCO'}`;
        await hoppie(m.from, 'cpdlc', reply);
        console.log(`${cs} -> ${m.from} [cpdlc]: ${reply}`);
      } else if (opt.answer !== 'unable') {
        const cda = `CDA${m.packet.slice(m.packet.indexOf('CLD') + 3)}`;
        await hoppie(m.from, 'telex', cda);
        console.log(`${cs} -> ${m.from} [telex]: ${cda.replace(/\r\n/g, ' / ')}`);
      }
    }
  }
  console.log('done');
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
