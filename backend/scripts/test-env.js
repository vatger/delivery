// Isolated test environment: builds backend/dist-test, starts it with a fresh data folder and the fake plugin.
// node scripts/test-env.js [port]   default 8090; frontend: launch.json "frontend-test" (8090) or "frontend-cdm" (8091)
// --no-build skips the build. Env for the fake plugin (READONLY=1, ONLINE=…, GRP_STANDS=…, VERSION=…) is passed on,
// CDM_SERVER_URL=off if the vIFF server is unreachable, CDM_MASTERS=EDDF:<login> for another CDM master (default the
// fake plugin's EDDF_DEL). Ctrl+C (or killing this process) stops both.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const args = process.argv.slice(2);
const port = Number(args.find((a) => /^\d+$/.test(a)) ?? 8090);
if (port === 8080) throw new Error('8080 is the user’s own backend (live EuroScope); pick another port');

const backend = path.resolve(__dirname, '..');
if (!args.includes('--no-build')) {
  fs.rmSync(path.join(backend, 'dist-test'), { recursive: true, force: true });
  const tsc = require.resolve('typescript/bin/tsc');
  const r = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.build.json', '--outDir', 'dist-test'], { cwd: backend, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const data = path.join(os.tmpdir(), `delivery-app-test-${port}`);
fs.rmSync(data, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });

const run = (name, script, extraArgs, env) => {
  const p = spawn(process.execPath, [script, ...extraArgs], { cwd: backend, env: { ...process.env, ...env } });
  const prefix = (s) => s.toString().replace(/^(?=.)/gm, `[${name}] `);
  p.stdout.on('data', (d) => process.stdout.write(prefix(d)));
  p.stderr.on('data', (d) => process.stderr.write(prefix(d)));
  p.on('exit', (code) => {
    console.log(`[${name}] exited with ${code}`);
    stop();
  });
  return p;
};

const children = [
  run('backend', 'dist-test/main.js', [], {
    PORT: String(port),
    LOCAL_CID: '1000001',
    DEV_LOGIN: '1',
    VATSIM_FEED_CHECK: 'off',
    DATA_DIR: data,
    // the fake plugin's login as CDM master; CDM_MASTERS= (empty) asks the real vIFF server instead
    CDM_MASTERS: process.env.CDM_MASTERS ?? 'EDDF:EDDF_DEL',
  }),
  // reconnects every 2 s, so it may start before the backend listens
  run('plugin', 'scripts/fake-plugin.js', [String(port)], { VSID_DIR: process.env.VSID_DIR ?? path.join(backend, 'fixtures') }),
];
console.log(`test env: backend ${port}, data ${data}`);

function stop() {
  for (const c of children) if (c.exitCode === null) c.kill();
  process.exitCode ??= 0;
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
