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
