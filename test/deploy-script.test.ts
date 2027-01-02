// deploy/gateway-host/deploy.sh against two throwaway git trees, with docker, systemctl, journalctl and curl stubbed:
// the order of steps, the checks that stop a broken web build or an unencrypted backup, and the automatic way back.
// Nothing real is touched; every key and file is synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const script = resolve('deploy/gateway-host/deploy.sh');
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim();

function write(file: string, text: string, mode = 0o644) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  chmodSync(file, mode);
}

const script_backup = resolve('scripts/backup-workspace-data.mjs');
const syntheticKey = () => Buffer.alloc(32, 0x5a).toString('base64') + '\n';

function setup(options: { realBackup?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deploy-'));
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'init', '-q', '-b', 'main', seed);
  git(seed, 'config', 'user.email', 'test@example.invalid');
  git(seed, 'config', 'user.name', 'test');
  write(join(seed, 'package-lock.json'), '{"v":1}\n');
  // Stand-in for the real backup script: records how it was called and answers like it (encrypted only with a key,
  // unless BACKUP_PLAIN says it ignores the key). realBackup puts the real script in the trees instead.
  write(
    join(seed, 'scripts/backup-workspace-data.mjs'),
    options.realBackup
      ? readFileSync(script_backup, 'utf8')
      : `import fs from 'node:fs';
const args = process.argv.slice(2);
fs.writeFileSync(process.env.BACKUP_MARK, args.join(' '));
const encrypted = args.includes('--encrypt-key-file') && !process.env.BACKUP_PLAIN;
console.log(JSON.stringify({ ok: true, backup: '20270101T000000Z', encrypted, files: 1 }));
`,
  );
  write(join(seed, 'app.txt'), 'A\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'A');
  const a = git(seed, 'rev-parse', 'HEAD');
  write(join(seed, 'app.txt'), 'B\n');
  git(seed, 'commit', '-q', '-am', 'B');
  const b = git(seed, 'rev-parse', 'HEAD');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'main');
  git(seed, 'checkout', '-q', '-b', 'side');
  write(join(seed, 'app.txt'), 'side\n');
  git(seed, 'commit', '-q', '-am', 'side');
  const side = git(seed, 'rev-parse', 'HEAD');
  git(seed, 'push', '-q', 'origin', 'side');

  const host = join(root, 'host');
  const web = join(root, 'web-tree');
  for (const tree of [host, web]) {
    git(root, 'clone', '-q', origin, tree);
    git(tree, 'checkout', '-q', '--detach', a);
  }
  // The web app now being served (commit A), with one hashed file an open tab may still ask for.
  write(join(web, 'web/dist/index.html'), 'old index\n');
  write(
    join(web, 'web/dist/assets/old-111.js'),
    "const id='test-client-id.apps.example'; const api='/gateway';\n",
  );

  const bin = join(root, 'bin');
  const log = join(root, 'calls.log');
  // docker: `npm run build -- --outDir dist-next` writes a build that carries the env it was given.
  write(
    join(bin, 'docker'),
    `#!/usr/bin/env bash
echo "docker $*" >> "${log}"
wd=""; cid=""; gw=""
while [ $# -gt 0 ]; do
  case "$1" in
    -w) wd="$2"; shift ;;
    -e) case "$2" in VITE_GOOGLE_CLIENT_ID=*) cid="\${2#*=}" ;; VITE_GATEWAY_URL=*) gw="\${2#*=}" ;; esac; shift ;;
  esac
  shift
done
[ -f "${root}/build-fails" ] && exit 1
if [ -n "$gw" ]; then
  [ -f "${root}/build-drops-id" ] && cid=""
  mkdir -p "$wd/dist-next/assets"
  echo "new index" > "$wd/dist-next/index.html"
  echo "const id='$cid'; const api='$gw';" > "$wd/dist-next/assets/new-222.js"
fi
`,
    0o755,
  );
  write(join(bin, 'systemctl'), `#!/usr/bin/env bash\necho "systemctl $*" >> "${log}"\n`, 0o755);
  write(
    join(bin, 'journalctl'),
    `#!/usr/bin/env bash\necho "runtimes running=2/100 busy=0 queued=0"\n`,
    0o755,
  );
  // curl: health answers unless the test says the new Gateway is broken (only after a restart to the new commit).
  write(
    join(bin, 'curl'),
    `#!/usr/bin/env bash
echo "curl $*" >> "${log}"
if [ -f "${root}/health-fails" ] && [ "$(git -C "${host}" rev-parse HEAD)" = "$(cat "${root}/health-fails")" ]; then exit 22; fi
exit 0
`,
    0o755,
  );
  write(
    join(root, 'gateway-host.env'),
    'STEP_GOOGLE_CLIENT_ID=test-client-id.apps.example\nSTEP_ALLOWED_DOMAINS=example.test\nOTHER=x\n',
  );
  mkdirSync(join(root, 'data'), { recursive: true });
  // The backup key at its default place ($HOME/.config/step-backup/backup.key), owner-only.
  const keyFile = join(root, '.config/step-backup/backup.key');
  write(keyFile, syntheticKey(), 0o600);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    HOME: root,
    GIT_CONFIG_GLOBAL: '/dev/null',
    BACKUP_MARK: join(root, 'backup-ran'),
    STEP_DEPLOY_HOST_TREE: host,
    STEP_DEPLOY_WEB_TREE: web,
    STEP_DEPLOY_ENV_FILE: join(root, 'gateway-host.env'),
    STEP_DEPLOY_DATA_DIR: join(root, 'data'),
    STEP_DEPLOY_BACKUPS: join(root, 'backups'),
    STEP_DEPLOY_HISTORY: join(root, 'history.log'),
    STEP_DEPLOY_NODE_BIN: dirname(process.execPath),
    STEP_DEPLOY_HEALTH_TRIES: '1',
    STEP_DEPLOY_WEB_DIST_KEEP: '3',
    STEP_WATCH_ENV: join(root, 'no-watchdog.env'),
  };
  const deploy = (...args: string[]) => spawnSync('bash', [script, ...args], { env, encoding: 'utf8' });
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');
  return { root, host, web, a, b, side, deploy, calls, env, keyFile };
}

test('deploys both trees, publishes the new web app in place and keeps old hashed files', () => {
  const t = setup();
  try {
    const r = t.deploy(t.b);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(git(t.host, 'rev-parse', 'HEAD'), t.b);
    assert.equal(git(t.web, 'rev-parse', 'HEAD'), t.b);
    assert.equal(readFileSync(join(t.web, 'web/dist/index.html'), 'utf8'), 'new index\n');
    assert.ok(existsSync(join(t.web, 'web/dist/assets/old-111.js')), 'an open tab still finds its old file');
    assert.ok(existsSync(join(t.web, 'web/dist/assets/new-222.js')));
    assert.ok(!existsSync(join(t.web, 'web/dist-next')));
    assert.ok(existsSync(join(t.root, 'backup-ran')), 'data backed up first');
    assert.match(
      readFileSync(join(t.root, 'backup-ran'), 'utf8'),
      new RegExp(`--encrypt-key-file ${t.keyFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
      'the data backup is encrypted with the default key',
    );
    assert.match(r.stdout, /backup ข้อมูลแล้ว \(เข้ารหัส\)/);
    assert.ok(!r.stdout.includes(syntheticKey().trim()), 'the key is never printed');
    assert.ok(
      existsSync(join(t.root, `backups/web-dist-${t.a.slice(0, 7)}/index.html`)),
      'served build saved',
    );
    assert.match(readFileSync(join(t.root, 'history.log'), 'utf8'), new RegExp(`${t.a} ${t.b} ok`));
    const calls = t.calls();
    assert.match(calls, /systemctl --user restart step-gateway/);
    assert.ok(!/npm ci/.test(calls), 'no npm ci when the lockfile did not change');
    assert.ok(calls.indexOf('npm run build') < calls.indexOf('systemctl'), 'built before the restart');
    assert.match(
      calls,
      /-e VITE_GOOGLE_HD=example\.test /,
      "Google's button lists only the organization's accounts",
    );
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

test('a build without the Google client id stops before any restart and leaves the live site as it was', () => {
  const t = setup();
  try {
    writeFileSync(join(t.root, 'build-drops-id'), '');
    const r = t.deploy(t.b);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Google client id/);
    assert.equal(git(t.web, 'rev-parse', 'HEAD'), t.a, 'web tree put back');
    assert.equal(git(t.host, 'rev-parse', 'HEAD'), t.a, 'Gateway tree never moved');
    assert.equal(readFileSync(join(t.web, 'web/dist/index.html'), 'utf8'), 'old index\n');
    assert.ok(!/systemctl/.test(t.calls()));
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

test('a Gateway that fails health after the restart is rolled back by itself', () => {
  const t = setup();
  try {
    writeFileSync(join(t.root, 'health-fails'), t.b);
    const r = t.deploy(t.b);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /ย้อนกลับสำเร็จ/);
    assert.equal(git(t.host, 'rev-parse', 'HEAD'), t.a);
    assert.equal(git(t.web, 'rev-parse', 'HEAD'), t.a);
    assert.equal(
      readFileSync(join(t.web, 'web/dist/index.html'), 'utf8'),
      'old index\n',
      'new web never published',
    );
    assert.equal((t.calls().match(/systemctl --user restart/g) ?? []).length, 2);
    assert.match(readFileSync(join(t.root, 'history.log'), 'utf8'), /failed/);
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

test('--rollback returns to the commit before the last deploy with its saved web build, no rebuild', () => {
  const t = setup();
  try {
    assert.equal(t.deploy(t.b).status, 0);
    const builds = (t.calls().match(/npm run build/g) ?? []).length;
    const r = t.deploy('--rollback');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(git(t.host, 'rev-parse', 'HEAD'), t.a);
    assert.equal(readFileSync(join(t.web, 'web/dist/index.html'), 'utf8'), 'old index\n');
    assert.equal((t.calls().match(/npm run build/g) ?? []).length, builds);
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

test('refuses a commit that is not on main, and --dry-run changes nothing', () => {
  const t = setup();
  try {
    const r = t.deploy(t.side);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ยังไม่อยู่บน main/);
    const d = t.deploy('--dry-run', t.b);
    assert.equal(d.status, 0, d.stdout + d.stderr);
    assert.match(d.stdout, /\[dry-run\] systemctl --user restart step-gateway/);
    assert.equal(git(t.host, 'rev-parse', 'HEAD'), t.a);
    assert.ok(!existsSync(join(t.root, 'backup-ran')));
    assert.equal(t.calls(), '');
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

test('prunes old web-dist-* rollback builds past STEP_DEPLOY_WEB_DIST_KEEP without touching data backups', () => {
  const t = setup();
  try {
    const backups = join(t.root, 'backups');
    const keptOld = join(backups, 'web-dist-newer01');
    const droppedOld1 = join(backups, 'web-dist-older01');
    const droppedOld2 = join(backups, 'web-dist-older02');
    const dataBackup = join(backups, '20261229T193001Z');
    for (const dir of [keptOld, droppedOld1, droppedOld2, dataBackup]) {
      write(join(dir, 'marker.txt'), 'ok\n');
    }
    utimesSync(droppedOld2, new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
    utimesSync(droppedOld1, new Date('2026-12-02T00:00:00Z'), new Date('2026-12-02T00:00:00Z'));
    utimesSync(keptOld, new Date('2026-12-03T00:00:00Z'), new Date('2026-12-03T00:00:00Z'));

    const r = t.deploy(t.b);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(existsSync(join(backups, `web-dist-${t.b.slice(0, 7)}`)), 'newly deployed build kept');
    assert.ok(existsSync(join(backups, `web-dist-${t.a.slice(0, 7)}`)), 'previous rollback build kept');
    assert.ok(existsSync(keptOld), 'newest older build within keep limit kept');
    assert.ok(!existsSync(droppedOld1), 'older build past keep limit pruned');
    assert.ok(!existsSync(droppedOld2), 'oldest build past keep limit pruned');
    assert.ok(existsSync(join(dataBackup, 'marker.txt')), 'SQLite data backup folder untouched');
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

/** The deploy stopped before the backup and before either tree or the Gateway was touched. */
function assertUntouched(t: ReturnType<typeof setup>) {
  assert.ok(!existsSync(join(t.root, 'backup-ran')), 'no backup ran');
  assert.equal(git(t.host, 'rev-parse', 'HEAD'), t.a);
  assert.equal(git(t.web, 'rev-parse', 'HEAD'), t.a);
  assert.equal(readFileSync(join(t.web, 'web/dist/index.html'), 'utf8'), 'old index\n');
  assert.equal(t.calls(), '', 'no build, restart or health check');
}

test('with no backup key the deploy stops before anything changes, with the way to make one', () => {
  const t = setup();
  try {
    rmSync(t.keyFile);
    const r = t.deploy(t.b);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ไม่พบคีย์เข้ารหัสไฟล์สำรอง/);
    assert.ok(r.stderr.includes(t.keyFile), 'names the key path');
    assert.match(r.stderr, /openssl rand -base64 32/);
    assertUntouched(t);

    // The suggested command makes a key the deploy accepts, and running it again never replaces that key.
    const make = /สร้างคีย์: (\(.*?\)) แล้ว/.exec(r.stderr)?.[1];
    assert.ok(make, 'prints a command to make the key');
    assert.match(make, /set -C;/);
    assert.equal(spawnSync('bash', ['-c', make], { encoding: 'utf8' }).status, 0);
    const made = readFileSync(t.keyFile, 'utf8');
    assert.equal(Buffer.from(made.trim(), 'base64').length, 32);
    const again = spawnSync('bash', ['-c', make], { encoding: 'utf8' });
    assert.notEqual(again.status, 0, 'a second run fails');
    assert.equal(readFileSync(t.keyFile, 'utf8'), made, 'the first key is kept');
    rmSync(t.keyFile);
    const d = t.deploy('--dry-run', t.b);
    assert.equal(d.status, 1, 'a dry run shows the same stop');
    assert.match(d.stderr, /ไม่พบคีย์เข้ารหัสไฟล์สำรอง/);
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

test('refuses a backup key others can read, one that is not 32 bytes, or one kept with the backups', () => {
  const t = setup();
  try {
    chmodSync(t.keyFile, 0o644);
    let r = t.deploy(t.b);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /chmod 600/);
    assertUntouched(t);

    write(t.keyFile, Buffer.alloc(16, 1).toString('base64') + '\n', 0o600);
    r = t.deploy(t.b);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ไม่ใช่ base64 ของ 32 ไบต์/);
    assertUntouched(t);

    const beside = join(t.root, 'backups/backup.key');
    write(beside, syntheticKey(), 0o600);
    t.env.STEP_DEPLOY_BACKUP_KEY_FILE = beside;
    r = t.deploy(t.b);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ต้องไม่อยู่ใน/);
    assertUntouched(t);
    assert.ok(!r.stderr.includes(syntheticKey().trim()), 'the key is never printed');
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

test('a backup that comes back unencrypted stops the deploy before any restart', () => {
  const t = setup();
  try {
    t.env.BACKUP_PLAIN = '1';
    const r = t.deploy(t.b);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ไม่ได้เข้ารหัส/);
    assert.equal(git(t.host, 'rev-parse', 'HEAD'), t.a);
    assert.equal(git(t.web, 'rev-parse', 'HEAD'), t.a);
    assert.ok(!/systemctl/.test(t.calls()));
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

test('with the real backup script the pre-deploy backup is ciphertext and restores with the key only', () => {
  const t = setup({ realBackup: true });
  try {
    const secret = 'ข้อความสังเคราะห์สำหรับทดสอบการเข้ารหัส';
    write(join(t.root, 'data/data/users/gsynthetic/files/memo.md'), secret + '\n');
    const r = t.deploy(t.b);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const backups = join(t.root, 'backups');
    const stamp = readdirSync(backups).find((name) => /^\d{8}T\d{6}Z$/.test(name));
    assert.ok(stamp, 'a data backup was made');
    const folder = join(backups, stamp);
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
    assert.equal(manifest.encrypted, true);
    const sealed = join(folder, 'data/data/users/gsynthetic/files/memo.md.enc');
    assert.ok(!readFileSync(sealed).includes(Buffer.from(secret)), 'no plain text in the backup');
    assert.ok(!existsSync(join(folder, 'data/data/users/gsynthetic/files/memo.md')));

    const restoreTool = (...args: string[]) =>
      spawnSync(process.execPath, ['--no-warnings', script_backup, ...args], { encoding: 'utf8' });
    const into = join(t.root, 'restore-drill/data');
    assert.equal(restoreTool('restore', '--backup', folder, '--to', into).status, 1, 'no key, no restore');
    assert.ok(!existsSync(into));
    const ok = restoreTool('restore', '--backup', folder, '--to', into, '--encrypt-key-file', t.keyFile);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.equal(JSON.parse(ok.stdout).ok, true);
    assert.equal(readFileSync(join(into, 'data/users/gsynthetic/files/memo.md'), 'utf8'), secret + '\n');
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});
