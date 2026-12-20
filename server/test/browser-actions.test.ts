import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserActions } from '../src/gateway/browser-actions.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';

type Call = { route: string; body: Record<string, any>; auth: string };

function setup(
  overrides: Partial<{
    mode: 'owner' | 'all';
    admin: boolean;
    approve: boolean;
    final: boolean;
    existing: string | null;
    run: string | undefined;
    policy: boolean;
    perDay: number;
  }> = {},
) {
  const o = {
    mode: 'all' as const,
    admin: false,
    approve: true,
    final: false,
    existing: null,
    run: 'run_1',
    policy: true,
    perDay: 400,
    ...overrides,
  };
  const calls: Call[] = [];
  const asked: { question: string; digest: string }[] = [];
  const audits: AuditEntry[] = [];
  const fake: typeof fetch = async (input, init) => {
    const route = String(input).split('/session/')[1];
    const body = JSON.parse(String(init?.body || '{}'));
    calls.push({ route, body, auth: String((init?.headers as any)?.authorization) });
    const reply = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    if (route === 'existing') return reply({ tab: o.existing });
    if (route === 'describe')
      return reply({ url: 'https://shop.example/cart', labels: ['สั่งซื้อ'], final: o.final });
    if (route === 'read' && body.tab === 'gone') return reply({ error: 'BROWSER_CLOSED' }, 409);
    return reply({ ok: route });
  };
  const actions = new BrowserActions({
    url: 'http://127.0.0.1:8895/',
    token: 'action-token',
    mode: o.mode,
    audit: (e) => audits.push(e),
    activeRun: () => o.run,
    confirm: async (_owner, _ws, _sid, _run, input) => {
      asked.push({ question: input.question, digest: input.digest });
      return o.approve;
    },
    isAdmin: () => o.admin,
    policyAllows: () => o.policy,
    actionsPerDay: o.perDay,
    fetch: fake,
  });
  return { actions, calls, asked, audits };
}

const host = (actions: BrowserActions, params: Record<string, unknown>, owner = 'u1', sid = 'chat1') =>
  actions.host(owner, 'ws_' + '0'.repeat(32), { sessionId: sid, ...params });

test('opening a new site asks once per conversation; the same site again does not', async () => {
  const { actions, calls, asked, audits } = setup();
  await host(actions, { action: 'open', url: 'https://shop.example/' });
  assert.equal(asked.length, 1);
  assert.match(asked[0].question, /ให้ผู้ช่วยเปิดเว็บไซต์นี้/);
  await host(actions, { action: 'open', url: 'https://shop.example/menu' });
  assert.equal(asked.length, 1, 'same site, no query: no second card');
  await host(actions, { action: 'open', url: 'https://shop.example/search?q=x' });
  assert.equal(asked.length, 2, 'a query is an explicit destination: asks');
  // Another conversation of the same person starts over.
  await host(actions, { action: 'open', url: 'https://shop.example/' }, 'u1', 'chat2');
  assert.equal(asked.length, 3);
  assert.ok(calls.every((c) => c.auth === 'Bearer action-token'));
  const owners = new Set(calls.map((c) => c.body.owner));
  assert.equal(owners.size, 2, 'each conversation has its own browser');
  assert.ok(audits.every((a) => a.action === 'browser.open' && a.outcome === 'done'));
  // Audit entries never carry the site.
  assert.ok(!JSON.stringify(audits).includes('shop.example'));
});

test('a final click asks; an ordinary click and filling go ahead; a declined card stops the action', async () => {
  const ordinary = setup();
  await host(ordinary.actions, { action: 'click', tab: 't', snapshot: 's', ref: 'e1' });
  await host(ordinary.actions, { action: 'fill', tab: 't', snapshot: 's', ref: 'e2', value: 'ไม่หวาน' });
  assert.equal(ordinary.asked.length, 0);
  assert.deepEqual(
    ordinary.calls.map((c) => c.route),
    ['describe', 'click', 'fill'],
  );
  assert.deepEqual(ordinary.calls[2].body.fields, [{ ref: 'e2', value: 'ไม่หวาน' }]);

  const final = setup({ final: true, approve: false });
  await assert.rejects(
    host(final.actions, { action: 'click', tab: 't', snapshot: 's', ref: 'e9' }),
    /BROWSER_ACTION_DECLINED/,
  );
  assert.match(final.asked[0].question, /ขั้นสุดท้าย[\s\S]*สั่งซื้อ/);
  assert.ok(!final.calls.some((c) => c.route === 'click'), 'nothing clicked after a no');
  assert.equal(final.audits.at(-1)?.outcome, 'cancelled');
});

test('switch, trial group, admin policy, run and daily limit are all checked', async () => {
  await assert.rejects(
    host(setup({ mode: 'owner', admin: false }).actions, { action: 'read', tab: 't' }),
    /BROWSER_ACTIONS_DISABLED/,
  );
  await host(setup({ mode: 'owner', admin: true }).actions, { action: 'read', tab: 't' });
  await assert.rejects(
    host(setup({ policy: false }).actions, { action: 'read', tab: 't' }),
    /BROWSER_ACTIONS_DISABLED/,
  );
  await assert.rejects(
    host(setup({ run: undefined }).actions, { action: 'read', tab: 't' }),
    /BROWSER_NOT_ALLOWED/,
  );
  const limited = setup({ perDay: 1 });
  await host(limited.actions, { action: 'click', tab: 't', snapshot: 's', ref: 'e1' });
  await assert.rejects(
    host(limited.actions, { action: 'click', tab: 't', snapshot: 's', ref: 'e1' }),
    /BROWSER_DAILY_LIMIT/,
  );
  await assert.rejects(host(setup().actions, { action: 'eval', tab: 't' }), /INVALID_INPUT/);
  await assert.rejects(host(setup().actions, { action: 'open', url: 'file:///etc/passwd' }), /INVALID_URL/);
  await assert.rejects(host(setup().actions, { action: 'read', tab: 'gone' }), /BROWSER_CLOSED/);
});

test('take-over input is checked before it reaches the page', async () => {
  const { actions, calls } = setup();
  const ws = 'ws_' + '0'.repeat(32);
  await actions.input('u1', ws, 'chat1', 'tab', { type: 'text', text: 'staff01' });
  await assert.rejects(
    actions.input('u1', ws, 'chat1', 'tab', { type: 'click', x: -1, y: 2 }),
    /INVALID_INPUT/,
  );
  await assert.rejects(actions.input('u1', ws, 'chat1', 'tab', { type: 'eval', code: '1' }), /INVALID_INPUT/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.owner, actions.ownerKey('u1', ws, 'chat1'));
});

test('Vault: save in the panel form, sign in with a handle, codes; the AI never sees a secret', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { WebVault } = await import('../src/gateway/vault.ts');
  const dir = await mkdtemp(join(tmpdir(), 'browser-vault-'));
  const calls: Call[] = [];
  const audits: AuditEntry[] = [];
  const expected = {
    origin: 'https://mis.example',
    url: 'https://mis.example/login',
    generation: 3,
    fingerprint: 'f',
  };
  const fake: typeof fetch = async (input, init) => {
    const route = String(input).split('/session/')[1];
    const body = JSON.parse(String(init?.body || '{}'));
    calls.push({ route, body, auth: String((init?.headers as any)?.authorization) });
    const reply = (value: unknown) =>
      new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
    if (route === 'vault-target') return reply({ origin: expected.origin, url: expected.url, generation: 3 });
    if (route === 'vault-form') return reply({ ...expected, fields: ['username', 'password'] });
    if (route === 'vault-fill')
      return reply({
        status: 'filled',
        filledFields: ['username', 'password'],
        submitted: true,
        navigated: true,
      });
    if (route === 'vault-code') return reply({ status: 'filled', filledFields: ['code'] });
    if (route === 'tabs') return reply({ tabs: [{ tab: 't1' }] });
    return reply({});
  };
  const vault = new WebVault(dir);
  const actions = new BrowserActions({
    url: 'http://127.0.0.1:8895',
    token: 'action-token',
    mode: 'all',
    audit: (e) => audits.push(e),
    activeRun: () => 'run_1',
    confirm: async () => true,
    isAdmin: () => false,
    vault,
    fetch: fake,
  });
  const ws = 'ws_' + '0'.repeat(32);
  const user = 'g' + '3'.repeat(20);
  const call = (params: Record<string, unknown>) =>
    actions.host(user, ws, { sessionId: 'chat1', tab: 't1', ...params });
  const waitPrompt = async () => {
    for (let i = 0; i < 50; i++) {
      const view = (await actions.tabs(user, ws, 'chat1')) as {
        vault?: { id: string; kind: string; pin: string };
      };
      if (view.vault) return view.vault;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error('no prompt');
  };
  try {
    // Nothing saved yet: an empty list, no form.
    assert.deepEqual(await call({ action: 'vault_list' }), { origin: 'https://mis.example', entries: [] });

    // save_login: the panel asks for a new PIN and the sign-in; a wrong-length PIN keeps the form open.
    const saving = call({ action: 'vault_save' });
    const form = await waitPrompt();
    assert.equal(form.kind, 'login');
    assert.equal(form.pin, 'setup');
    await assert.rejects(
      actions.answerVault(user, ws, 'chat1', form.id, { pin: '12', username: 'staff01', password: 'Pw-1' }),
      /VAULT_PIN_INVALID/,
    );
    await assert.rejects(actions.answerVault('someone', ws, 'chat1', form.id, {}), /NOT_FOUND/);
    await actions.answerVault(user, ws, 'chat1', form.id, {
      pin: '246810',
      username: 'staff01',
      password: 'Pw-1',
    });
    const saved = (await saving) as Record<string, unknown>;
    assert.equal(saved.saved, true);
    assert.equal(typeof saved.handle, 'string');
    assert.ok(!JSON.stringify(saved).includes('Pw-1'), 'the AI gets no password');
    const typed = calls.find((c) => c.route === 'vault-fill')!;
    assert.equal(typed.body.password, 'Pw-1');
    assert.equal(typed.body.submit, true);
    assert.deepEqual(typed.body.expected, expected);

    // list then fill by handle: no card, no form while unlocked.
    const listed = (await call({ action: 'vault_list' })) as {
      entries: { handle: string; identifier: string }[];
    };
    assert.equal(listed.entries[0].identifier, 'staff01');
    assert.equal(listed.entries[0].handle, saved.handle, 'the same entry keeps its handle in this chat');
    await call({ action: 'vault_fill', handle: listed.entries[0].handle });
    await assert.rejects(call({ action: 'vault_fill', handle: 'made-up' }), /VAULT_ACCESS_DENIED/);
    // A handle belongs to its conversation.
    await assert.rejects(
      actions.host(user, ws, {
        sessionId: 'chat2',
        tab: 't1',
        action: 'vault_fill',
        handle: listed.entries[0].handle,
      }),
      /VAULT_ACCESS_DENIED/,
    );

    // Locked: filling asks for the PIN in the panel first; cancelling stops.
    vault.lock(user);
    const locked = call({ action: 'vault_fill', handle: listed.entries[0].handle });
    const unlock = await waitPrompt();
    assert.equal(unlock.kind, 'unlock');
    actions.cancelVault(user, ws, 'chat1', unlock.id);
    await assert.rejects(locked, /VAULT_CANCELLED/);

    // A code without a saved authenticator is typed by the employee in the panel.
    const coding = call({ action: 'vault_code' });
    const box = await waitPrompt();
    assert.equal(box.kind, 'code');
    assert.equal(box.pin, 'none');
    await actions.answerVault(user, ws, 'chat1', box.id, { code: '654321' });
    await coding;
    assert.equal(calls.filter((c) => c.route === 'vault-code').at(-1)!.body.code, '654321');

    // Audit lines carry no site and no secret.
    const text = JSON.stringify(audits);
    assert.ok(audits.some((a) => a.action === 'browser.vault_save' && a.outcome === 'done'));
    for (const secret of ['Pw-1', 'staff01', 'mis.example', '654321']) assert.ok(!text.includes(secret));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
