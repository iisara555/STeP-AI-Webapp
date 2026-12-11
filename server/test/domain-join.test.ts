import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { googleIdTokenAuth } from '../src/gateway/auth.ts';
import { domainJoin, joinsByDomain, parseJoinDomains } from '../src/gateway/domain-join.ts';
import { fileInvites } from '../src/gateway/invites.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';

// Synthetic domains and a synthetic signing key only; no request leaves the machine.
const ORG = 'step.example';
const OPEN = new Set([ORG]);

test('only an exact, verified match of email domain and hd joins', () => {
  const ok = (email: unknown, hd: unknown, emailVerified: unknown = true) =>
    joinsByDomain({ email, hd, emailVerified }, OPEN);
  assert.equal(ok('staff@step.example', 'step.example'), true);
  assert.equal(ok('Staff@STEP.Example', 'Step.EXAMPLE'), true, 'case does not matter');
  const refused: [string, unknown, unknown, unknown?][] = [
    ['look-alike prefix', 'staff@evil-step.example', 'evil-step.example'],
    ['look-alike suffix', 'staff@step.example.evil.com', 'step.example.evil.com'],
    ['subdomain not listed', 'staff@x.step.example', 'x.step.example'],
    ['parent domain of a listed subdomain', 'staff@example', 'example'],
    ['email domain differs from hd', 'staff@evil.com', 'step.example'],
    ['hd differs from email domain', 'staff@step.example', 'evil.com'],
    ['personal Google account (no hd)', 'staff@gmail.com', undefined],
    ['hd missing but email matches', 'staff@step.example', undefined],
    ['email not verified', 'staff@step.example', 'step.example', false],
    ['verified as a string', 'staff@step.example', 'step.example', 'true'],
    ['two @ signs', 'a@b@step.example', 'step.example'],
    ['no local part', '@step.example', 'step.example'],
    ['no email', undefined, 'step.example'],
    ['substring in local part', 'step.example@evil.com', 'evil.com'],
  ];
  for (const [label, email, hd, verified] of refused)
    assert.equal(ok(email, hd, verified ?? true), false, label);
  assert.equal(
    joinsByDomain(
      { email: 'staff@x.step.example', hd: 'x.step.example', emailVerified: true },
      new Set(['x.step.example']),
    ),
    true,
    'a subdomain joins only when it is listed itself',
  );
});

test('STEP_JOIN_DOMAINS takes only plain domains that sign-in already accepts', () => {
  const allowed = new Set(['step.example', 'x.step.example']);
  assert.deepEqual(parseJoinDomains(undefined, allowed), new Set());
  assert.deepEqual(parseJoinDomains('  ', allowed), new Set());
  assert.deepEqual(parseJoinDomains('STEP.Example, x.step.example', allowed), allowed);
  for (const bad of [
    '*.step.example',
    '@step.example',
    'staff@step.example',
    'step',
    'other.example',
    '.step.example',
  ])
    assert.throws(() => parseJoinDomains(bad, allowed), /STEP_JOIN_DOMAINS/, bad);
});

// --- through the real sign-in check, with a real invite file -----------------------------------------------------

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'synthetic-key';
const NOW = Date.UTC(2026, 11, 11, 9, 0, 0);
const CLIENT = 'synthetic-client.apps.googleusercontent.com';
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(claims: Record<string, unknown>) {
  const head = b64({ alg: 'RS256', kid: KID, typ: 'JWT' });
  const body = b64(claims);
  return `Bearer ${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')}`;
}
const claims = (email: string, hd: string | undefined, sub = '110169484474386276334') => ({
  iss: 'https://accounts.google.com',
  aud: CLIENT,
  sub,
  email,
  email_verified: true,
  hd,
  iat: NOW / 1000 - 10,
  exp: NOW / 1000 + 3600,
});

async function setup(join_?: Set<string>) {
  const dir = await mkdtemp(join(tmpdir(), 'domain-join-'));
  const file = join(dir, 'invites.txt');
  const allowed = new Set([ORG, 'partner.example']);
  const invites = fileInvites(file, allowed);
  await invites.add('boss@step.example');
  const audit: AuditEntry[] = [];
  const auth = googleIdTokenAuth({
    clientId: CLIENT,
    domains: [...allowed],
    invited: () => invites.list(),
    admins: new Set(['boss@step.example']),
    keys: async () => [{ ...publicKey.export({ format: 'jwk' }), kid: KID }],
    now: () => NOW,
    ...(join_ ? { join: domainJoin({ domains: join_, invites, audit: (e) => audit.push(e) }) } : {}),
  });
  return { dir, file, invites, audit, auth, done: () => rm(dir, { recursive: true, force: true }) };
}

test('without STEP_JOIN_DOMAINS an uninvited organization account is still refused', async () => {
  const s = await setup();
  try {
    assert.equal(await s.auth(token(claims('new@step.example', ORG))), null);
    assert.equal((await s.invites.list()).has('new@step.example'), false);
  } finally {
    await s.done();
  }
});

test('an uninvited account of a join domain signs in as ordinary staff and is added to the invite list', async () => {
  const s = await setup(new Set([ORG]));
  try {
    const who = await s.auth(token(claims('New.Staff@Step.Example', ORG)));
    assert.deepEqual(who, {
      userId: 'g110169484474386276334',
      email: 'new.staff@step.example',
      admin: false,
    });
    assert.match(await readFile(s.file, 'utf8'), /^boss@step\.example\nnew\.staff@step\.example\n$/);
    assert.equal((await stat(s.file)).mode & 0o777, 0o600);
    assert.deepEqual(s.audit, [
      { actor: 'g110169484474386276334', action: 'invite.auto_join', outcome: 'done' },
    ]);
    // A second sign-in finds the invite and does not join (or log) again.
    assert.ok(await s.auth(token(claims('new.staff@step.example', ORG))));
    assert.equal(s.audit.length, 1);
  } finally {
    await s.done();
  }
});

test('a domain sign-in accepts but that is not a join domain still needs an invite', async () => {
  const s = await setup(new Set([ORG]));
  try {
    assert.equal(await s.auth(token(claims('guest@partner.example', 'partner.example'))), null);
    assert.equal(s.audit.length, 0);
  } finally {
    await s.done();
  }
});

test('a look-alike or unverified account never joins', async () => {
  const s = await setup(new Set([ORG]));
  try {
    for (const c of [
      claims('x@evil-step.example', 'evil-step.example'),
      claims('x@step.example.evil.com', 'step.example.evil.com'),
      claims('x@sub.step.example', 'sub.step.example'),
      claims('x@step.example', undefined),
      claims('x@gmail.com', undefined),
      { ...claims('x@step.example', ORG), email_verified: false },
    ])
      assert.equal(await s.auth(token(c)), null, JSON.stringify(c.email));
    assert.deepEqual([...(await s.invites.list())], ['boss@step.example']);
  } finally {
    await s.done();
  }
});

test('someone an administrator removed stays out until invited again', async () => {
  const s = await setup(new Set([ORG]));
  try {
    assert.ok(await s.auth(token(claims('leaver@step.example', ORG))));
    await s.invites.remove('leaver@step.example');
    assert.equal(await s.auth(token(claims('leaver@step.example', ORG))), null);
    assert.deepEqual(s.audit.at(-1), {
      actor: 'g110169484474386276334',
      action: 'invite.auto_join',
      outcome: 'refused',
      code: 'REMOVED',
    });
    assert.equal((await s.invites.list()).has('leaver@step.example'), false);
    // An administrator's invite lifts it.
    await s.invites.add('leaver@step.example');
    assert.equal(await s.invites.blocked('leaver@step.example'), false);
    assert.ok(await s.auth(token(claims('leaver@step.example', ORG))));
  } finally {
    await s.done();
  }
});
