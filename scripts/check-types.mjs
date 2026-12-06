// Type-checks the web, packages, scripts and tests strictly. Any diagnostics inside the pinned harness/ submodule
// are left to Desktop CI (which installs Desktop-only SDK dependencies such as @github/copilot-sdk and qrcode),
// matching scripts/check-server-types.mjs.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const compiler = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
const tsc = spawnSync(process.execPath, [compiler, '--noEmit', '--pretty', 'false'], {
  encoding: 'utf8',
});
if (tsc.error) throw tsc.error;
const lines = (tsc.stdout + tsc.stderr).split('\n').filter((line) => /error TS\d+/.test(line));
const own = lines.filter((line) => !line.startsWith('harness/'));
for (const line of own) console.error(line);
if (own.length || (tsc.status !== 0 && !lines.length)) process.exit(1);
console.log(`web/root types ok (${lines.length} engine diagnostics left to Desktop CI)`);
