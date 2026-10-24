// Dev stub: npm i ws && node server.js. Prints plugin frames; stdin lines are sent to the plugin as commands
// (e.g. SQUAWK|DLH123|1234, ROUTE|DLH123|<route>, CLEARED|DLH123|5000, TAGFN|DLH123|27).
const { WebSocketServer } = require('ws');
const wss = new WebSocketServer({ port: 8080, path: '/plugin' });
wss.on('connection', (ws, req) => {
  console.log('plugin connected from', req.socket.remoteAddress);
  ws.on('message', m => console.log(m.toString()));
  ws.on('close', (code, reason) => console.log('plugin disconnected', code, reason.toString()));
  ws.on('error', e => console.log('socket error', e.message));
});
process.stdin.on('data', d => wss.clients.forEach(c => c.send(d.toString().trim())));
