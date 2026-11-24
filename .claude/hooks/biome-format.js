// PostToolUse hook: format + lint the edited file with the Biome of its package (backend/ or frontend/).
// Lint errors that Biome cannot fix are fed back to Claude (exit 2); everything else stays silent.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  const file = JSON.parse(input).tool_input?.file_path;
  if (!file || !/\.(c|m)?(js|ts)x?$|\.json$|\.css$/.test(file)) return;
  const root = process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, '../..');
  const rel = path.relative(root, file).split(path.sep);
  if (!['backend', 'frontend'].includes(rel[0])) return;
  const pkg = path.join(root, rel[0]);
  const biome = path.join(pkg, 'node_modules/@biomejs/biome/bin/biome');
  if (!fs.existsSync(biome)) return;
  const r = spawnSync(process.execPath, [biome, 'check', '--write', '--no-errors-on-unmatched', file], { cwd: pkg, encoding: 'utf8' });
  if (r.status !== 0) {
    process.stderr.write(`biome check ${rel.join('/')} failed:\n${r.stdout}${r.stderr}`);
    process.exit(2);
  }
});
