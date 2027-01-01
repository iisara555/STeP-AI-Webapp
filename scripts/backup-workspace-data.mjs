#!/usr/bin/env node
// Backs up the Cloud Workspace data folder (STEP_DATA_ROOT) and checks that a backup restores.
//
//   node scripts/backup-workspace-data.mjs backup --data ~/step-gateway-data --out ~/step-gateway-backups [--keep 14] [--archive <dir>] [--encrypt-key-file /etc/step-ai/backup.key]
//     --archive: backups past --keep are moved into <dir> (same disk) instead of deleted.
//   node scripts/backup-workspace-data.mjs verify --backup ~/step-gateway-backups/<stamp> [--encrypt-key-file /etc/step-ai/backup.key]
//   node scripts/backup-workspace-data.mjs restore --backup ~/step-gateway-backups/<stamp> --to <new folder> [--encrypt-key-file …]
//     restore: decrypts into a folder that does not exist yet and keeps it only when every file checks out.
//
// SQLite files are copied with SQLite's online backup, so a running Gateway or runtime is never caught mid-write;
// other files are copied as they are (or AES-256-GCM encrypted when --encrypt-key-file is supplied, SEC-013).
// Symbolic links, sockets, SQLite side files (-wal, -shm, -journal), temporary meeting audio spools, .env files,
// private keys, and active session databases (gateway-sessions.sqlite) are excluded. Every copy is listed with its
// size and SHA-256. Output is counts only: no file names, no content. Needs Node 22.16 or newer (node:sqlite backup).
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { backup as sqliteBackup, DatabaseSync } from 'node:sqlite';

const SQLITE = /\.(sqlite|sqlite3|db)$/;
const SIDE_FILE = /\.(sqlite|sqlite3|db)-(wal|shm|journal)$/;
const STAMP = /^\d{8}T\d{6}Z$/;
// Deployments back up either STEP_DATA_ROOT or its parent to also keep the invites file.
const AUDIO_SPOOL = /^(?:data\/)?meeting-audio(?:\/|$)/;
// Exclude secrets, environment files, and ephemeral session token DBs from backups (SEC-013).
const EXCLUDED_SENSITIVE =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|[^/]+\.env|gateway-sessions\.sqlite|[^/]*\.(?:key|pem|p12|pfx))$/i;

async function readEncryptionKey(keyFile) {
  if (!keyFile) return null;
  let raw;
  try {
    raw = (await readFile(resolve(keyFile), 'utf8')).trim();
  } catch {
    fail('อ่าน --encrypt-key-file ไม่ได้');
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) fail('--encrypt-key-file ต้องเป็น base64 ของ 32 ไบต์ (openssl rand -base64 32)');
  return key;
}

async function encryptFile(srcPath, dstPath, key, aad) {
  const plain = await readFile(srcPath);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('step-backup:' + aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  await writeFile(dstPath, Buffer.concat([iv, tag, ciphertext]), { mode: 0o600 });
}

async function decryptFile(srcPath, dstPath, key, aad) {
  const sealed = await readFile(srcPath);
  if (sealed.length < 28) throw new Error('DECRYPT_FAILED');
  const iv = sealed.subarray(0, 12);
  const tag = sealed.subarray(12, 28);
  const ciphertext = sealed.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from('step-backup:' + aad, 'utf8'));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  await writeFile(dstPath, plain, { mode: 0o600 });
}

function fail(message) {
  console.error(`backup-workspace-data: ${message}`);
  process.exit(1);
}

function args(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i];
    if (!key?.startsWith('--') || rest[i + 1] === undefined) fail(`ไม่รู้จักตัวเลือก ${key ?? ''}`);
    options[key.slice(2)] = rest[i + 1];
  }
  return { command, options };
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** Every regular file under root, as paths relative to it; links and special files are counted, never followed. */
async function walk(root, exclude = () => false, dir = root, found = { files: [], skipped: 0 }) {
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    const key = relative(root, path).split(sep).join('/');
    if (exclude(key)) {
      found.skipped++;
      continue;
    }
    const info = await lstat(path);
    if (info.isDirectory()) await walk(root, exclude, path, found);
    else if (info.isFile() && !SIDE_FILE.test(name)) found.files.push(relative(root, path));
    else found.skipped++;
  }
  return found;
}

/**
 * PRAGMA integrity_check on a copy this tool has just written, never on a live database. Opening a WAL-mode copy
 * read-only leaves an empty -wal and a -shm beside it; they hold no data and are removed, so a backup keeps only the
 * listed files (found in the 2027-01-01 restore drill: 52 of them in an encrypted backup).
 */
async function copyIsSound(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  let ok;
  try {
    const row = db.prepare('PRAGMA integrity_check').get();
    ok = Boolean(row) && Object.values(row)[0] === 'ok';
  } finally {
    db.close();
  }
  for (const side of ['-wal', '-shm']) await rm(path + side, { force: true });
  return ok;
}

async function backup({ data, out, keep = '14', archive, 'encrypt-key-file': encryptKeyFile }) {
  if (!data || !out) fail('ต้องระบุ --data และ --out');
  const keepCount = Number(keep);
  if (!Number.isSafeInteger(keepCount) || keepCount < 1) fail('--keep ต้องเป็นจำนวนเต็มบวก');
  const encKey = await readEncryptionKey(encryptKeyFile);
  const source = resolve(data);
  const target = resolve(out);
  if (target === source || target.startsWith(source + sep)) fail('--out ต้องอยู่นอก --data');
  const shelf = archive ? resolve(archive) : undefined;
  if (
    shelf &&
    (shelf === target || shelf.startsWith(target + sep) || shelf === source || shelf.startsWith(source + sep))
  )
    fail('--archive ต้องอยู่นอก --out และ --data');
  await mkdir(target, { recursive: true, mode: 0o700 });

  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  const partial = join(target, `.${stamp}.${randomUUID()}.partial`);
  const files = [];
  try {
    const { files: names, skipped } = await walk(
      source,
      (path) => AUDIO_SPOOL.test(path) || EXCLUDED_SENSITIVE.test(path),
    );
    for (const name of names) {
      const relKey = name.split(sep).join('/');
      const from = join(source, name);
      const plainDest = join(partial, 'data', name);
      const finalDest = encKey ? `${plainDest}.enc` : plainDest;
      await mkdir(dirname(plainDest), { recursive: true, mode: 0o700 });
      const sqlite = SQLITE.test(name);
      if (sqlite) {
        const db = new DatabaseSync(from, { readOnly: true });
        try {
          await sqliteBackup(db, plainDest);
        } finally {
          db.close();
        }
        if (!(await copyIsSound(plainDest))) throw new Error('SQLITE_INTEGRITY');
      } else {
        await copyFile(from, plainDest);
      }
      const plainSha = await sha256(plainDest);
      if (encKey) {
        await encryptFile(plainDest, finalDest, encKey, relKey);
        await rm(plainDest, { force: true });
      }
      await chmod(finalDest, 0o600);
      files.push({
        path: relKey,
        sqlite,
        bytes: (await lstat(finalDest)).size,
        sha256: plainSha,
        ...(encKey ? { encrypted: true, cipherSha256: await sha256(finalDest) } : {}),
      });
    }
    const manifest = {
      version: encKey ? 2 : 1,
      encrypted: Boolean(encKey),
      createdAt: new Date().toISOString(),
      skipped,
      files,
    };
    await writeFile(join(partial, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    await rename(partial, join(target, stamp));
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    fail(`สำรองไม่สำเร็จ (${error?.code ?? error?.message ?? 'unknown'})`);
  }

  // Keep the newest `keep` backups; never touch anything that is not a finished backup folder. With --archive the
  // older ones are moved there, not deleted (pre-deploy backups, 2026-12-25: three were lost to the count).
  const finished = (await readdir(target)).filter((name) => STAMP.test(name)).sort();
  let archived = 0;
  if (shelf) await mkdir(shelf, { recursive: true, mode: 0o700 });
  for (const old of finished.slice(0, Math.max(0, finished.length - keepCount))) {
    if (!shelf) {
      await rm(join(target, old), { recursive: true, force: true });
      continue;
    }
    try {
      await rename(join(target, old), join(shelf, old));
      archived++;
    } catch {
      // Taken name or another disk: the backup stays where it is rather than being deleted.
    }
  }

  const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  console.log(
    JSON.stringify({
      ok: true,
      backup: stamp,
      encrypted: Boolean(encKey),
      files: files.length,
      sqlite: files.filter((f) => f.sqlite).length,
      bytes,
      kept: Math.min(finished.length, keepCount),
      ...(shelf ? { archived } : {}),
    }),
  );
}

async function readManifest(folder) {
  const root = resolve(folder);
  try {
    return { root, manifest: JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')) };
  } catch {
    fail('ไม่พบ manifest.json หรืออ่านไม่ได้');
  }
}

async function manifestKey(manifest, encryptKeyFile) {
  const encKey = manifest.encrypted ? await readEncryptionKey(encryptKeyFile) : null;
  if (manifest.encrypted && !encKey) fail('สำรองนี้เข้ารหัสไว้ ต้องระบุ --encrypt-key-file');
  return encKey;
}

/** Copies (or decrypts) every listed file into dest and checks each one against the manifest. */
async function restoreFiles(root, manifest, encKey, dest) {
  const problems = { missing: 0, changed: 0, sqliteBroken: 0, extra: 0, rawAudio: 0 };
  for (const file of manifest.files) {
    if (AUDIO_SPOOL.test(file.path)) {
      problems.rawAudio++;
      continue;
    }
    const from = join(root, 'data', ...file.path.split('/')) + (file.encrypted ? '.enc' : '');
    const to = join(dest, ...file.path.split('/'));
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    try {
      if (file.encrypted) {
        if (file.cipherSha256 && (await sha256(from)) !== file.cipherSha256) {
          problems.changed++;
          continue;
        }
        await decryptFile(from, to, encKey, file.path);
      } else {
        await copyFile(from, to);
      }
      await chmod(to, 0o600);
    } catch (err) {
      if (err?.code === 'ENOENT') problems.missing++;
      else problems.changed++;
      continue;
    }
    if ((await sha256(to)) !== file.sha256) problems.changed++;
    else if (file.sqlite && !(await copyIsSound(to))) problems.sqliteBroken++;
  }
  const listed = new Set(manifest.files.map((file) => file.path + (file.encrypted ? '.enc' : '')));
  problems.extra = (await walk(join(root, 'data'))).files.filter(
    (p) => !listed.has(p.split(sep).join('/')),
  ).length;
  return problems;
}

function report(ok, manifest, problems) {
  console.log(
    JSON.stringify({
      ok,
      ...(manifest.encrypted ? { encrypted: true } : {}),
      files: manifest.files.length,
      ...problems,
    }),
  );
}

/** Restores the backup into a fresh temporary folder and checks every file against the manifest. */
async function verify({ backup: folder, 'encrypt-key-file': encryptKeyFile }) {
  if (!folder) fail('ต้องระบุ --backup');
  const { root, manifest } = await readManifest(folder);
  const encKey = await manifestKey(manifest, encryptKeyFile);
  const restore = await mkdtemp(join(tmpdir(), 'step-restore-'));
  let problems;
  try {
    problems = await restoreFiles(root, manifest, encKey, restore);
  } finally {
    await rm(restore, { recursive: true, force: true });
  }
  const ok = Object.values(problems).every((count) => count === 0);
  report(ok, manifest, problems);
  if (!ok) process.exit(1);
}

/**
 * Restores (decrypting when needed) into a new folder --to, which must not exist yet, and keeps it only when every
 * file matches the manifest. Folders are 0700 and files 0600. It never writes into a live data folder: the person
 * stops the Gateway and moves the result into place themselves (docs/backup-restore-drill.md).
 */
async function restoreBackup({ backup: folder, to, 'encrypt-key-file': encryptKeyFile }) {
  if (!folder || !to) fail('ต้องระบุ --backup และ --to');
  const { root, manifest } = await readManifest(folder);
  const dest = resolve(to);
  if (dest === root || dest.startsWith(root + sep)) fail('--to ต้องอยู่นอกโฟลเดอร์สำรอง');
  const taken = await lstat(dest).then(
    () => true,
    (err) => (err?.code === 'ENOENT' ? false : fail('ตรวจ --to ไม่ได้')),
  );
  if (taken) fail('--to ต้องเป็นโฟลเดอร์ใหม่ที่ยังไม่มี (กันเขียนทับข้อมูลที่ใช้อยู่)');
  const encKey = await manifestKey(manifest, encryptKeyFile);
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  const partial = `${dest}.${randomUUID()}.partial`;
  await mkdir(partial, { mode: 0o700 });
  let problems;
  try {
    problems = await restoreFiles(root, manifest, encKey, partial);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    fail(`กู้ไม่สำเร็จ (${error?.code ?? error?.message ?? 'unknown'})`);
  }
  const ok = Object.values(problems).every((count) => count === 0);
  if (ok) await rename(partial, dest);
  else await rm(partial, { recursive: true, force: true });
  report(ok, manifest, problems);
  if (!ok) process.exit(1);
}

const { command, options } = args(process.argv.slice(2));
if (command === 'backup') await backup(options);
else if (command === 'verify') await verify(options);
else if (command === 'restore') await restoreBackup(options);
else fail('ใช้ backup, verify หรือ restore');
