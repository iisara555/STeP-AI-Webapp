import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createVerify, hkdfSync, randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import {
  PushService,
  assertSafePushEndpoint,
  encryptWebPushPayload,
  vapidPublicKeyToKeyObject,
} from '../src/gateway/push.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'alice', email: 'alice@step.example', admin: false },
  bob: { userId: 'bob', email: 'bob@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

function decryptAes128Gcm(blob: Buffer, receiverPrivate: ReturnType<typeof createECDH>, authSecret: Buffer) {
  const salt = blob.subarray(0, 16);
  const rs = blob.readUInt32BE(16);
  assert.equal(rs, 4096);
  const idlen = blob.readUInt8(20);
  const asPublic = blob.subarray(21, 21 + idlen);
  const encrypted = blob.subarray(21 + idlen);
  const ciphertext = encrypted.subarray(0, encrypted.length - 16);
  const tag = encrypted.subarray(encrypted.length - 16);

  const uaPublic = receiverPrivate.getPublicKey();
  const ecdhSecret = receiverPrivate.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16),
  );
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12),
  );

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.equal(padded.at(-1), 0x02);
  return JSON.parse(padded.subarray(0, -1).toString('utf8'));
}

test('RFC 8291 encryption round-trips cleanly and VAPID JWT verifies against public key', async () => {
  const receiver = createECDH('prime256v1');
  receiver.generateKeys();
  const authSecret = randomBytes(16);
  const p256dh = Buffer.from(receiver.getPublicKey()).toString('base64url');
  const auth = authSecret.toString('base64url');

  const dataRoot = await mkdtemp(joinTmp('step-push-crypto-'));
  const sentRequests: { url: string; authHeader: string; body: Buffer }[] = [];
  const push = new PushService({
    dataRoot,
    fetcher: async (url, init) => {
      sentRequests.push({
        url: String(url),
        authHeader: String((init?.headers as Record<string, string>).Authorization || ''),
        body: Buffer.from(init?.body as Uint8Array),
      });
      return new Response('', { status: 201 });
    },
  });

  const cfg = await push.config('alice');
  assert.equal(cfg.enabled, true);
  assert.ok(cfg.publicKey && cfg.publicKey.length > 80);

  await push.subscribe('alice', { endpoint: 'https://push.example.test/sub/1', keys: { p256dh, auth } });
  const delivery = await push.notify('alice', 'approval-needed');
  assert.equal(delivery.sent, 1);
  assert.equal(sentRequests.length, 1);

  // Verify ES256 VAPID signature and audience claim.
  const match = /^vapid t=([^,]+), k=(.+)$/.exec(sentRequests[0].authHeader);
  assert.ok(match);
  assert.equal(match[2], cfg.publicKey);
  const [headerB64, claimsB64, sigB64] = match[1].split('.');
  const claims = JSON.parse(Buffer.from(claimsB64, 'base64url').toString('utf8'));
  assert.equal(claims.aud, 'https://push.example.test');
  const verifier = createVerify('SHA256');
  verifier.update(`${headerB64}.${claimsB64}`);
  verifier.end();
  assert.equal(
    verifier.verify(
      { key: vapidPublicKeyToKeyObject(cfg.publicKey), dsaEncoding: 'ieee-p1363' },
      Buffer.from(sigB64, 'base64url'),
    ),
    true,
  );

  // Decrypt AES-128-GCM payload and confirm it is completely content-free.
  const payload = decryptAes128Gcm(sentRequests[0].body, receiver, authSecret);
  assert.equal(payload.title, 'STeP AI รอการยืนยันจากคุณ');
  assert.equal(payload.url, '/');
  assert.doesNotMatch(JSON.stringify(payload), /alice|secret|confidential/i);
});

test('SSRF guard rejects http, loopback, private IP, and cloud metadata push endpoints', () => {
  for (const bad of [
    'http://push.example.test/1',
    'https://localhost/push',
    'https://127.0.0.1/push',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/push',
    'https://192.168.1.20/push',
    'https://[::1]/push',
    'https://user:pass@push.example.test/1',
  ]) {
    assert.throws(() => assertSafePushEndpoint(bad), /INVALID_INPUT|FORBIDDEN/);
  }
  assert.equal(
    assertSafePushEndpoint('https://fcm.googleapis.com/fcm/send/abc').origin,
    'https://fcm.googleapis.com',
  );
});

test('PushService prunes 410 Gone subscriptions, respects preferences, rate-limits tests, and isolates users', async () => {
  const dataRoot = await mkdtemp(joinTmp('step-push-gw-'));
  const driver = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: driver.driver });
  const runs = new RunService(manager, () => {}, DEFAULT_QUOTAS);
  let statusToReturn = 201;
  const push = new PushService({
    dataRoot,
    fetcher: async () => new Response('', { status: statusToReturn }),
  });
  runs.setNotifier((userId, kind) => void push.notify(userId, kind));

  const server = createGateway({
    manager,
    runs,
    authenticate,
    audit: () => {},
    quotas: DEFAULT_QUOTAS,
    push,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, path: string, init: RequestInit = {}) =>
    fetch(baseUrl + path, {
      ...init,
      headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json', ...init.headers },
    });

  try {
    const rec = createECDH('prime256v1');
    rec.generateKeys();
    const keys = {
      p256dh: Buffer.from(rec.getPublicKey()).toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    };
    const subRes = await call('alice', '/api/push/subscriptions', {
      method: 'POST',
      body: JSON.stringify({ endpoint: 'https://push.example.test/alice-1', keys, label: 'Phone' }),
    });
    assert.equal(subRes.status, 201);
    assert.equal((await subRes.json()).deviceCount, 1);

    // Bob sees 0 devices (cross-user isolation).
    const bobCfg = await (await call('bob', '/api/push/config')).json();
    assert.equal(bobCfg.deviceCount, 0);

    // Preferences disable run-complete notifications.
    const prefRes = await call('alice', '/api/push/preferences', {
      method: 'PATCH',
      body: JSON.stringify({ runComplete: false }),
    });
    assert.equal(prefRes.status, 200);
    assert.equal((await push.notify('alice', 'run-complete')).sent, 0);

    // 410 Gone auto-prunes dead subscription.
    statusToReturn = 410;
    const pruned = await push.notify('alice', 'proactive');
    assert.equal(pruned.removed, 1);
    const afterPrune = await (await call('alice', '/api/push/config')).json();
    assert.equal(afterPrune.deviceCount, 0);

    // Rate-limit test endpoint after 5 requests.
    statusToReturn = 201;
    await call('alice', '/api/push/subscriptions', {
      method: 'POST',
      body: JSON.stringify({ endpoint: 'https://push.example.test/alice-2', keys }),
    });
    for (let i = 0; i < 5; i++) {
      assert.equal((await call('alice', '/api/push/test', { method: 'POST', body: '{}' })).status, 200);
    }
    assert.equal((await call('alice', '/api/push/test', { method: 'POST', body: '{}' })).status, 429);
  } finally {
    server.close();
  }
});

function joinTmp(prefix: string) {
  return `${tmpdir()}/${prefix}`;
}

test('encryptWebPushPayload rejects malformed subscriber keys', () => {
  assert.throws(() => encryptWebPushPayload('hi', { p256dh: 'bad', auth: 'bad' }), /INVALID_INPUT/);
});
