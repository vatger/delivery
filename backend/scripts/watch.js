// Console view of the flight list: prints it on every update.
// node scripts/watch.js [airport] [port]
const WebSocket = require('ws');

const airport = (process.argv[2] || 'EDDF').toUpperCase();
const port = process.argv[3] || process.env.PORT || 8080;

function connect() {
  const ws = new WebSocket(`ws://localhost:${port}/ui?airport=${airport}`);
  ws.on('message', (m) => {
    const msg = JSON.parse(m.toString());
    if (msg.type !== 'state') return console.log(msg);
    const s = msg.settings;
    console.clear();
    console.log(
      `${airport}  plugin: ${msg.pluginConnected ? 'connected' : 'NOT connected'}  ` +
        `dep: ${s.depRwys.join(',') || '-'}  arr: ${s.arrRwys.join(',') || '-'}  lvp: ${s.lvp}  ` +
        `known SIDs: ${(s.knownSids || []).length}  ${new Date().toLocaleTimeString()}`,
    );
    console.table(
      msg.flights.map((f) => {
        const b = f.suggestion.best;
        return {
          callsign: f.callsign,
          type: `${f.acftType}/${f.wtc} ${f.engineCount}${f.engineType}`,
          rnav: f.rnav ? 'yes' : 'NO',
          dest: f.dest,
          'ES sid': f.sid && `${f.sid}/${f.rwy}`,
          suggestion: b ? `${b.sid}/${b.rwy}` : '-',
          initial: b ? b.initial : '',
          cfl: f.clearedAlt || '',
          sqk: f.squawk,
          clr: f.cleared ? 'x' : '',
          pos: f.position ? `${f.position.lat.toFixed(4)},${f.position.lon.toFixed(4)}` : '-',
          equip: `${f.capabilities} ${f.acftInfo}`,
        };
      }),
    );
  });
  ws.on('close', () => setTimeout(connect, 2000));
  ws.on('error', () => {});
}
connect();
