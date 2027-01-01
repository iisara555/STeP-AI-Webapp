import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'backup-workspace-data.mjs');
const node = (...args: string[]) => run(process.execPath, ['--no-warnings', SCRIPT, ...args]);

async function syntheticData(root: string) {
  const workspace = join(root, 'data', 'users', 'gsynthetic', 'workspaces', 'w1');
  await mkdir(join(workspace, 'files'), { recursive: true });
  const db = new DatabaseSync(join(workspace, 'workspace.sqlite'));
  db.exec(
    "PRAGMA journal_mode = WAL; CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('ข้อมูลจำลอง')",
  );
  await writeFile(join(workspace, 'files', 'draft.docx'), 'synthetic');
  await writeFile(join(root, 'data', 'invites.txt'), 'someone@step.example\n');
  await symlink('/etc/hostname', join(root, 'data', 'outside-link'));
  // Left open, so the WAL side files exist while the backup runs, as with a live Gateway.
  return db;
}

const listFiles = async (dir: string) =>
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);

test('backs up live SQLite and files, skips links, keeps the newest backups and verifies a restore', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-backup-'));
  const db = await syntheticData(root);
  try {
    const out = join(root, 'backups');
    const first = JSON.parse(
      (await node('backup', '--data', join(root, 'data'), '--out', out, '--keep', '2')).stdout,
    );
    assert.equal(first.ok, true);
    assert.equal(first.files, 3);
    assert.equal(first.sqlite, 1);
    const stdout = JSON.stringify(first);
    assert.ok(!stdout.includes('invites') && !stdout.includes('someone'), 'output names no files or content');

    const folder = join(out, first.backup);
    assert.equal((await stat(folder)).mode & 0o777, 0o700);
    const copy = new DatabaseSync(
      join(folder, 'data', 'users', 'gsynthetic', 'workspaces', 'w1', 'workspace.sqlite'),
    );
    assert.deepEqual(
      copy
        .prepare('SELECT body FROM notes')
        .all()
        .map((row) => row.body),
      ['ข้อมูลจำลอง'],
    );
    copy.close();

    const verified = JSON.parse((await node('verify', '--backup', folder)).stdout);
    assert.deepEqual(verified, {
      ok: true,
      files: 3,
      missing: 0,
      changed: 0,
      sqliteBroken: 0,
      extra: 0,
      rawAudio: 0,
    });

    // A changed file is reported and the check fails.
    await appendFile(join(folder, 'data', 'invites.txt'), 'tampered\n');
    await assert.rejects(node('verify', '--backup', folder), (error: { code: number; stdout: string }) => {
      assert.equal(error.code, 1);
      assert.equal(JSON.parse(error.stdout).changed, 1);
      return true;
    });

    for (let i = 0; i < 2; i++) {
      await new Promise((done) => setTimeout(done, 1100));
      await node('backup', '--data', join(root, 'data'), '--out', out, '--keep', '2');
    }
    assert.equal((await readdir(out)).filter((name) => /^\d{8}T\d{6}Z$/.test(name)).length, 2);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('with --archive, backups past --keep are moved aside, never deleted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-backup-'));
  const db = await syntheticData(root);
  try {
    const out = join(root, 'backups');
    const shelf = join(root, 'backups-archive');
    const stamps: string[] = [];
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((done) => setTimeout(done, 1100));
      const result = JSON.parse(
        (await node('backup', '--data', join(root, 'data'), '--out', out, '--keep', '2', '--archive', shelf))
          .stdout,
      );
      stamps.push(result.backup);
      assert.equal(result.archived, i === 2 ? 1 : 0);
    }
    const isStamp = (name: string) => /^\d{8}T\d{6}Z$/.test(name);
    assert.deepEqual((await readdir(out)).filter(isStamp).sort(), stamps.slice(1));
    assert.deepEqual((await readdir(shelf)).filter(isStamp), stamps.slice(0, 1));
    // The moved backup is whole: it still verifies.
    await node('verify', '--backup', join(shelf, stamps[0]));
    await assert.rejects(
      node('backup', '--data', join(root, 'data'), '--out', out, '--archive', join(out, 'old')),
      (error: any) => {
        assert.equal(error.code, 1);
        return true;
      },
    );
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('excludes the temporary audio spool in both layouts and refuses to restore a legacy spool file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-backup-audio-'));
  try {
    const data = join(root, 'source', 'data');
    const spool = join(data, 'meeting-audio');
    const transcript = join(data, 'users', 'synthetic', 'files');
    await mkdir(spool, { recursive: true });
    await mkdir(transcript, { recursive: true });
    await writeFile(join(spool, 'synthetic.webm'), 'synthetic raw audio');
    await writeFile(join(transcript, 'transcript.md'), 'ข้อความทดสอบ');
    for (const [source, prefix] of [
      [data, ''],
      [join(root, 'source'), 'data/'],
    ]) {
      const out = join(root, prefix ? 'parent-backups' : 'root-backups');
      const result = JSON.parse((await node('backup', '--data', source, '--out', out)).stdout);
      const folder = join(out, result.backup);
      const manifestPath = join(folder, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      assert.deepEqual(
        manifest.files.map((file: { path: string }) => file.path),
        [prefix + 'users/synthetic/files/transcript.md'],
      );
      await node('verify', '--backup', folder);
      manifest.files.push({ path: prefix + 'meeting-audio/synthetic.webm' });
      await writeFile(manifestPath, JSON.stringify(manifest));
      await assert.rejects(node('verify', '--backup', folder), (error: { stdout: string }) => {
        const result = JSON.parse(error.stdout);
        assert.equal(result.rawAudio, 1);
        assert.equal(result.missing, 0);
        return true;
      });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('refuses a backup folder inside the data folder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-backup-'));
  try {
    await mkdir(join(root, 'data'));
    await assert.rejects(node('backup', '--data', join(root, 'data'), '--out', join(root, 'data', 'b')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('SEC-013: supports AES-256-GCM encrypted backups, verifies tampering, and excludes .env/keys/session DBs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-backup-enc-'));
  try {
    const data = join(root, 'data');
    const out = join(root, 'backups');
    await mkdir(join(data, 'users', 'g1', 'files'), { recursive: true });
    await writeFile(join(data, 'users', 'g1', 'files', 'memo.md'), 'ข้อความความลับสังเคราะห์');
    await writeFile(join(data, '.env'), 'STEP_AI_KEY=must-never-be-backed-up\n');
    await writeFile(join(data, 'gateway-host.env'), 'STEP_GOOGLE_TOKEN_KEY=secret\n');
    await writeFile(join(data, 'gateway-sessions.sqlite'), 'ephemeral-sessions');
    await writeFile(join(data, 'private.key'), 'private-key');

    const keyFile = join(root, 'backup.key');
    await writeFile(keyFile, Buffer.alloc(32, 0x42).toString('base64') + '\n');

    const res = JSON.parse(
      (await node('backup', '--data', data, '--out', out, '--encrypt-key-file', keyFile)).stdout,
    );
    assert.equal(res.ok, true);
    assert.equal(res.encrypted, true);
    assert.equal(res.files, 1);

    const folder = join(out, res.backup);
    const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'));
    assert.equal(manifest.encrypted, true);
    assert.deepEqual(
      manifest.files.map((f: { path: string }) => f.path),
      ['users/g1/files/memo.md'],
    );
    const encBytes = await readFile(join(folder, 'data', 'users', 'g1', 'files', 'memo.md.enc'));
    assert.ok(
      !encBytes.toString('utf8').includes('ข้อความความลับสังเคราะห์'),
      'Backup file must be ciphertext',
    );

    // Verify succeeds with the right key and fails without a key or with a wrong key
    const verified = JSON.parse(
      (await node('verify', '--backup', folder, '--encrypt-key-file', keyFile)).stdout,
    );
    assert.equal(verified.ok, true);
    assert.equal(verified.encrypted, true);
    await assert.rejects(node('verify', '--backup', folder));
    const wrongKeyFile = join(root, 'wrong.key');
    await writeFile(wrongKeyFile, Buffer.alloc(32, 0x99).toString('base64') + '\n');
    await assert.rejects(node('verify', '--backup', folder, '--encrypt-key-file', wrongKeyFile));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('restore decrypts into a new owner-only folder, refuses an existing or inside folder, and keeps nothing on a bad file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-backup-restore-'));
  const db = await syntheticData(root);
  try {
    const out = join(root, 'backups');
    const keyFile = join(root, 'backup.key');
    await writeFile(keyFile, Buffer.alloc(32, 0x42).toString('base64') + '\n', { mode: 0o600 });
    const made = JSON.parse(
      (await node('backup', '--data', join(root, 'data'), '--out', out, '--encrypt-key-file', keyFile))
        .stdout,
    );
    const folder = join(out, made.backup);
    const into = join(root, 'drill', 'data');
    // The synthetic database is in WAL mode, as the live ones are: checking a copy must leave no -wal/-shm beside it.
    assert.deepEqual(
      (await listFiles(join(folder, 'data'))).filter((name) => !name.endsWith('.enc')),
      [],
      'an encrypted backup holds ciphertext only',
    );

    const restored = JSON.parse(
      (await node('restore', '--backup', folder, '--to', into, '--encrypt-key-file', keyFile)).stdout,
    );
    assert.equal(restored.ok, true);
    assert.equal(restored.encrypted, true);
    assert.equal(restored.files, 3);
    assert.ok(!JSON.stringify(restored).includes('invites'), 'output names no files');
    assert.equal((await listFiles(into)).length, 3, 'only the listed files are restored');
    const dbPath = join(into, 'users', 'gsynthetic', 'workspaces', 'w1', 'workspace.sqlite');
    assert.equal((await stat(into)).mode & 0o777, 0o700);
    assert.equal((await stat(dbPath)).mode & 0o777, 0o600);
    assert.equal((await stat(join(into, 'invites.txt'))).mode & 0o777, 0o600);
    const copy = new DatabaseSync(dbPath, { readOnly: true });
    assert.deepEqual(
      copy
        .prepare('SELECT body FROM notes')
        .all()
        .map((row) => row.body),
      ['ข้อมูลจำลอง'],
    );
    copy.close();
    assert.equal(await readFile(join(into, 'invites.txt'), 'utf8'), 'someone@step.example\n');

    // Never over a folder that exists (a live data folder), never inside the backup, never without the key.
    await assert.rejects(node('restore', '--backup', folder, '--to', into, '--encrypt-key-file', keyFile));
    await assert.rejects(
      node('restore', '--backup', folder, '--to', join(folder, 'x'), '--encrypt-key-file', keyFile),
    );
    await assert.rejects(node('restore', '--backup', folder, '--to', join(root, 'no-key')));

    // A changed file fails the restore and leaves no folder behind.
    const sealed = join(folder, 'data', 'invites.txt.enc');
    const bytes = await readFile(sealed);
    bytes[bytes.length - 1] ^= 1;
    await writeFile(sealed, bytes);
    const bad = join(root, 'drill-bad');
    await assert.rejects(
      node('restore', '--backup', folder, '--to', bad, '--encrypt-key-file', keyFile),
      (error: { stdout: string }) => {
        assert.equal(JSON.parse(error.stdout).changed, 1);
        return true;
      },
    );
    assert.deepEqual(
      (await readdir(root)).filter((name) => name.startsWith('drill-bad')),
      [],
      'nothing kept',
    );
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
