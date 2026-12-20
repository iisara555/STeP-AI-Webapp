import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebVault, UNLOCK_MS, vaultOrigin } from '../src/gateway/vault.ts';

const user = 'g' + '1'.repeat(20);
const other = 'g' + '2'.repeat(20);
const SEED = 'JBSWY3DPEHPK3PXP';

async function withVault(run: (vault: WebVault, dir: string, clock: { now: number }) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'web-vault-'));
  const clock = { now: Date.parse('2026-12-20T03:00:00Z') };
  try {
    await run(new WebVault(dir, () => clock.now), dir, clock);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('vaultOrigin keeps https sites only, as an origin', () => {
  assert.equal(vaultOrigin('https://mis.example.org/login?next=1'), 'https://mis.example.org');
  assert.equal(vaultOrigin('shop.example'), 'https://shop.example');
  assert.throws(() => vaultOrigin('http://shop.example'), /VAULT_ORIGIN_INVALID/);
  assert.throws(() => vaultOrigin('https://a:b@shop.example'), /VAULT_ORIGIN_INVALID/);
});

test('the file holds no secret and opens only with the PIN; the key lasts 30 minutes', async () => {
  await withVault(async (vault, dir, clock) => {
    assert.deepEqual(await vault.state(user), { setUp: false, unlocked: false, entries: [] });
    await assert.rejects(vault.setUp(user, '123'), /VAULT_PIN_INVALID/);
    await vault.setUp(user, '246810');
    await assert.rejects(vault.setUp(user, '246810'), /VAULT_EXISTS/);
    const saved = await vault.save(user, {
      origin: 'https://shop.example/login',
      secret: { username: 'staff01@example.org', password: 'S3cret-ผ่าน', otpSecret: SEED },
    });
    assert.equal(saved.origin, 'https://shop.example');
    assert.equal(saved.label, 'shop.example');

    const path = join(dir, 'users', user, 'vault.json');
    const raw = await readFile(path, 'utf8');
    for (const secret of ['S3cret', 'staff01', SEED]) assert.ok(!raw.includes(secret), `${secret} is sealed`);
    assert.equal((await stat(path)).mode & 0o777, 0o600);

    // Only this person, only this site.
    await assert.rejects(vault.forSite(other, 'https://shop.example'), /VAULT_LOCKED/);
    assert.deepEqual(await vault.forSite(user, 'https://other.example'), []);
    const [entry] = await vault.forSite(user, 'https://shop.example');
    assert.deepEqual(entry, {
      id: saved.id,
      label: 'shop.example',
      identifier: 'staff01@example.org',
      twoFactor: true,
    });
    await assert.rejects(vault.secret(user, saved.id, 'https://other.example'), /VAULT_ORIGIN_CHANGED/);
    assert.equal((await vault.secret(user, saved.id, 'https://shop.example')).password, 'S3cret-ผ่าน');
    assert.match((await vault.code(user, saved.id, 'https://shop.example'))!, /^\d{6}$/);

    clock.now += UNLOCK_MS + 1;
    assert.equal(vault.unlocked(user), false);
    await assert.rejects(vault.secret(user, saved.id, 'https://shop.example'), /VAULT_LOCKED/);

    // A new process (a restart) knows nothing until the PIN is given again.
    const restarted = new WebVault(dir, () => clock.now);
    await assert.rejects(restarted.unlock(user, '000000'), /VAULT_PIN_WRONG/);
    await restarted.unlock(user, '246810');
    assert.equal(
      (await restarted.secret(user, saved.id, 'https://shop.example')).username,
      'staff01@example.org',
    );
  });
});

test('five wrong PINs lock the Vault for 15 minutes; a new PIN and a reset work', async () => {
  await withVault(async (vault, _dir, clock) => {
    await vault.setUp(user, '246810');
    vault.lock(user);
    for (let i = 0; i < 4; i++) await assert.rejects(vault.unlock(user, '111111'), /VAULT_PIN_WRONG/);
    await assert.rejects(vault.unlock(user, '111111'), /VAULT_PIN_LOCKED_OUT/);
    await assert.rejects(vault.unlock(user, '246810'), /VAULT_PIN_LOCKED_OUT/, 'even the right PIN waits');
    clock.now += 15 * 60_000 + 1;
    await vault.unlock(user, '246810');

    const saved = await vault.save(user, {
      origin: 'https://shop.example',
      label: 'ร้านค้า',
      secret: { username: 'a', password: 'one' },
    });
    // The same site and user name replaces the earlier entry.
    await vault.save(user, { origin: 'https://shop.example', secret: { username: 'a', password: 'two' } });
    assert.equal((await vault.state(user)).entries.length, 1);
    assert.notEqual((await vault.state(user)).entries[0].id, saved.id);

    await vault.changePin(user, '246810', '13572468');
    vault.lock(user);
    await assert.rejects(vault.unlock(user, '246810'), /VAULT_PIN_WRONG/);
    await vault.unlock(user, '13572468');
    const [entry] = await vault.forSite(user, 'https://shop.example');
    assert.equal((await vault.secret(user, entry.id, 'https://shop.example')).password, 'two');

    await assert.rejects(
      vault.save(user, {
        origin: 'https://shop.example',
        secret: { username: 'b', password: 'x', otpSecret: 'nope' },
      }),
      /VAULT_OTP_INVALID/,
    );
    await vault.remove(user, entry.id);
    assert.equal((await vault.state(user)).entries.length, 0);
    await vault.reset(user);
    assert.deepEqual(await vault.state(user), { setUp: false, unlocked: false, entries: [] });
  });
});
