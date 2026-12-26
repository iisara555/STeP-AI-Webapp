// Replying to an email card from the card itself: draft, undo, send, tone. Synthetic accounts and mail only; the
// Gmail and AI calls are stubs, nothing leaves the test.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ActiveAssistant, replyAddress } from '../src/gateway/active-assistant.ts';
import { AssistantPrep } from '../src/gateway/assistant-prep.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';

const EMAIL = 'alice@step.example';
const DRAFT = 'เรียน ทีมทดสอบ\nรับทราบครับ จะแจ้งกลับภายใน [เติมวันที่]\nขอบคุณครับ';

function fakeGoogle(services: string[]) {
  const writes: { operation: string; params?: Record<string, unknown>; body?: Record<string, unknown> }[] =
    [];
  let fail = '';
  const service = {
    async connection(userId: string) {
      if (userId !== 'alice') return null;
      return {
        email: EMAIL,
        services: services as never[],
        connectedAt: '2026-11-30T00:00:00.000Z',
        activeReadGeneration: 'grant-1',
      };
    },
    async read(_userId: string, req: { operation: string; params?: Record<string, unknown> }) {
      if (req.operation === 'gmail.list') return { messages: [{ id: 'mail-1' }] };
      if (req.operation === 'gmail.get')
        return {
          id: 'mail-1',
          threadId: 'thr1',
          text: 'รบกวนพิจารณาแผนจัดกิจกรรมที่แนบมา',
          headers: [
            { name: 'Subject', value: 'ขออนุมัติแผนจัดกิจกรรม' },
            { name: 'From', value: 'ทีมทดสอบ <test@step.example>' },
            { name: 'Reply-To', value: 'ฝ่ายแผน <plan@step.example>' },
            { name: 'Message-ID', value: '<abc123@mail.step.example>' },
            { name: 'Date', value: 'Mon, 30 Nov 2026 09:00:00 +0700' },
          ],
        };
      return {};
    },
    async write(
      _userId: string,
      req: { operation: string; params?: Record<string, unknown>; body?: Record<string, unknown> },
    ) {
      if (fail) throw new Error(fail);
      writes.push(req);
      if (req.operation === 'gmail.draft') return { id: `draft-${writes.length}`, message: { id: 'm' } };
      if (req.operation === 'gmail.send') return { id: 'sent-1', threadId: 'thr1' };
      return { ok: true };
    },
  };
  return { service, writes, failWith: (code: string) => (fail = code) };
}

async function setup(options: { services?: string[]; writeAllowed?: () => boolean; tone?: string } = {}) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-assistant-mail-'));
  const now = { value: Date.parse('2026-11-30T10:15:00+07:00') };
  const google = fakeGoogle(options.services ?? ['gmail-read', 'gmail-draft', 'gmail-send']);
  const audit: AuditEntry[] = [];
  const sent: string[] = [];
  const prep = new AssistantPrep({
    dataRoot,
    ai: () => ({ baseUrl: 'http://ai.invalid/v1', model: 'synthetic', token: 't' }),
    privacy: (text) => ({ action: 'pass', redactedText: text }),
    audit: () => {},
    now: () => now.value,
    fetch: (async (_url: string, init: RequestInit) => {
      const body = String(init.body);
      sent.push(body);
      const draft = body.includes('น้ำเสียงที่ขอ')
        ? (options.tone ?? 'ขอบคุณครับ แจ้งกลับภายใน [เติมวันที่]')
        : DRAFT;
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ draft }) } }] }));
    }) as typeof fetch,
  });
  const active = new ActiveAssistant({
    dataRoot,
    google: google.service,
    ...(options.writeAllowed ? { googleWriteAllowed: options.writeAllowed } : {}),
    invited: async () => true,
    audit: (entry) => audit.push(entry as AuditEntry),
    now: () => now.value,
    prep,
  });
  await active.setEnabled('alice', EMAIL, true, { 'ai-prep': true });
  await active.sweep();
  await prep.settled();
  const state = await active.state('alice', EMAIL);
  const card = state.suggestions.find((s) => s.kind === 'email-reply')!;
  return { dataRoot, active, google, audit, sent, state, card };
}

test('replyAddress takes the address out of a header and refuses anything else', () => {
  assert.equal(replyAddress('ทีมทดสอบ <Test@Step.example>'), 'Test@Step.example');
  assert.equal(replyAddress('plan@step.example'), 'plan@step.example');
  assert.equal(replyAddress('no address here'), undefined);
  assert.equal(replyAddress('a <b@c.example>, d <e@f.example>'), undefined);
});

test('a draft from the card goes to the Reply-To in the same thread, folds the card, and undo deletes it', async () => {
  const { dataRoot, active, google, audit, state, card } = await setup();
  try {
    assert.deepEqual(state.can, { draft: true, send: true, rsvp: false, tone: true });
    assert.equal(card.meta?.replyTo, 'plan@step.example');
    assert.equal((card.meta as Record<string, unknown>).messageId, undefined, 'Gmail ids stay on the server');
    assert.equal((card.meta as Record<string, unknown>).inReplyTo, undefined);

    const after = (await active.mail('alice', EMAIL, card.id, {
      action: 'draft',
      text: ' แก้แล้ว\r\nขอบคุณครับ ',
    })) as {
      suggestions: typeof state.suggestions;
    };
    assert.deepEqual(google.writes[0], {
      operation: 'gmail.draft',
      body: {
        to: ['plan@step.example'],
        subject: 'Re: ขออนุมัติแผนจัดกิจกรรม',
        text: 'แก้แล้ว\nขอบคุณครับ',
        threadId: 'thr1',
        inReplyTo: '<abc123@mail.step.example>',
      },
    });
    const folded = after.suggestions.find((s) => s.id === card.id);
    assert.equal(folded?.mail?.state, 'drafted');
    const stored = await readFile(join(dataRoot, 'users', 'alice', 'active-assistant.json'), 'utf8');
    assert.match(stored, /"mailDone"/);
    assert.ok(!stored.includes('แก้แล้ว'), 'the reply text is not kept on disk');

    await assert.rejects(
      active.mail('alice', EMAIL, card.id, { action: 'draft', text: 'อีกรอบ' }),
      /ASSISTANT_MAIL_DONE/,
    );

    await active.mail('alice', EMAIL, card.id, { action: 'undo' });
    assert.deepEqual(google.writes[1], { operation: 'gmail.drafts.delete', params: { draftId: 'draft-1' } });
    const back = (await active.state('alice', EMAIL)).suggestions.find((s) => s.id === card.id);
    assert.equal(back?.mail, undefined, 'after undo the card is open again');
    assert.deepEqual(
      audit.filter((a) => a.action === 'assistant.mail').map((a) => a.outcome),
      ['drafted', 'undone'],
    );
    assert.ok(
      audit.every((a) => !JSON.stringify(a).includes('แก้แล้ว')),
      'the audit holds no mail text',
    );
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('a send after a draft sends once, removes the card draft, and cannot be undone or sent again', async () => {
  const { dataRoot, active, google, card } = await setup();
  try {
    await active.mail('alice', EMAIL, card.id, { action: 'draft', text: 'ร่างแรก' });
    const presses = await Promise.allSettled([
      active.mail('alice', EMAIL, card.id, { action: 'send', text: 'ส่งจริง' }),
      active.mail('alice', EMAIL, card.id, { action: 'send', text: 'ส่งจริง' }),
    ]);
    assert.deepEqual(
      presses.map((p) => p.status).sort(),
      ['fulfilled', 'rejected'],
      'a double press does not send twice',
    );
    assert.equal(google.writes.filter((w) => w.operation === 'gmail.send').length, 1);
    assert.ok(google.writes.some((w) => w.operation === 'gmail.drafts.delete'));
    const state = await active.state('alice', EMAIL);
    assert.equal(state.suggestions.find((s) => s.id === card.id)?.mail?.state, 'sent');
    await assert.rejects(active.mail('alice', EMAIL, card.id, { action: 'undo' }), /INVALID_INPUT/);
    await assert.rejects(
      active.mail('alice', EMAIL, card.id, { action: 'send', text: 'อีกครั้ง' }),
      /ASSISTANT_MAIL_DONE/,
    );
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('no Gmail write without the grant, with the organization switch off, or on someone else’s card', async () => {
  const draftOnly = await setup({ services: ['gmail-read', 'gmail-draft'] });
  try {
    assert.deepEqual(draftOnly.state.can, { draft: true, send: false, rsvp: false, tone: true });
    await assert.rejects(
      draftOnly.active.mail('alice', EMAIL, draftOnly.card.id, { action: 'send', text: 'x' }),
      /GOOGLE_SCOPE_MISSING/,
    );
    await assert.rejects(
      draftOnly.active.mail('bob', 'bob@step.example', draftOnly.card.id, { action: 'draft', text: 'x' }),
      /NOT_FOUND/,
    );
    assert.equal(draftOnly.google.writes.length, 0);
  } finally {
    await rm(draftOnly.dataRoot, { recursive: true, force: true });
  }

  let allowed = true;
  const off = await setup({ writeAllowed: () => allowed });
  try {
    allowed = false;
    const state = await off.active.state('alice', EMAIL);
    assert.equal(state.can?.draft, false);
    assert.equal(state.can?.send, false);
    await assert.rejects(
      off.active.mail('alice', EMAIL, off.card.id, { action: 'draft', text: 'x' }),
      /GOOGLE_SCOPE_MISSING/,
    );
    assert.equal(off.google.writes.length, 0);
  } finally {
    await rm(off.dataRoot, { recursive: true, force: true });
  }
});

test('a failed Gmail write leaves the card open and is audited by code only', async () => {
  const { dataRoot, active, google, audit, card } = await setup();
  try {
    google.failWith('GOOGLE_RATE_LIMIT');
    await assert.rejects(
      active.mail('alice', EMAIL, card.id, { action: 'send', text: 'ส่ง' }),
      /GOOGLE_RATE_LIMIT/,
    );
    assert.equal(
      (await active.state('alice', EMAIL)).suggestions.find((s) => s.id === card.id)?.mail,
      undefined,
    );
    assert.ok(audit.some((a) => a.action === 'assistant.mail' && a.outcome === 'send:failed'));
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('a tone rewrites the text on the card through the AI, and a reply that adds a link is refused', async () => {
  const ok = await setup();
  try {
    const result = await ok.active.mail('alice', EMAIL, ok.card.id, {
      action: 'tone',
      tone: 'brief',
      text: 'ร่างของฉัน',
    });
    assert.deepEqual(result, { text: 'ขอบคุณครับ แจ้งกลับภายใน [เติมวันที่]' });
    assert.ok(ok.sent.at(-1)?.includes('ร่างของฉัน'));
    assert.equal(ok.google.writes.length, 0, 'a tone never writes to Gmail');
  } finally {
    await rm(ok.dataRoot, { recursive: true, force: true });
  }
  const link = await setup({ tone: 'ดูรายละเอียดที่ https://evil.example/x' });
  try {
    await assert.rejects(
      link.active.mail('alice', EMAIL, link.card.id, { action: 'tone', tone: 'formal', text: 'ร่างของฉัน' }),
      /ASSISTANT_TONE_FAILED/,
    );
  } finally {
    await rm(link.dataRoot, { recursive: true, force: true });
  }
});

test('an invitation card answers the event once with the Calendar write grant, then leaves the feed', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-assistant-rsvp-'));
  const now = Date.parse('2026-11-30T10:15:00+07:00');
  const answers: { eventId: string; response: string }[] = [];
  let services = ['calendar-read'];
  const google = {
    async connection(userId: string) {
      if (userId !== 'alice') return null;
      return {
        email: EMAIL,
        services: services as never[],
        connectedAt: '2026-11-30T00:00:00.000Z',
        activeReadGeneration: 'grant-1',
      };
    },
    async read(_userId: string, req: { operation: string }) {
      if (req.operation === 'calendar.events')
        return {
          items: [
            {
              id: 'evt_20261130T070000Z',
              summary: 'ประชุมทดสอบแผนงาน',
              start: { dateTime: '2026-11-30T14:00:00+07:00' },
              end: { dateTime: '2026-11-30T15:00:00+07:00' },
              attendees: [{ self: true, responseStatus: 'needsAction' }],
            },
          ],
        };
      return {};
    },
    async respondToInvite(_userId: string, eventId: string, response: 'accepted' | 'declined') {
      answers.push({ eventId, response });
      return { ok: true as const };
    },
  };
  const active = new ActiveAssistant({
    dataRoot,
    google,
    invited: async () => true,
    audit: () => {},
    now: () => now,
  });
  try {
    await active.setEnabled('alice', EMAIL, true);
    await active.sweep();
    let state = await active.state('alice', EMAIL);
    const card = state.suggestions.find((s) => s.kind === 'invitation')!;
    assert.ok(card, 'the waiting invitation has a card');
    assert.equal(
      (card.meta as Record<string, unknown> | undefined)?.eventId,
      undefined,
      'event id stays on the server',
    );
    assert.equal(state.can?.rsvp, false);
    await assert.rejects(active.rsvp('alice', EMAIL, card.id, 'accepted'), /GOOGLE_SCOPE_MISSING/);
    assert.equal(answers.length, 0);

    services = ['calendar'];
    state = await active.state('alice', EMAIL);
    assert.equal(state.can?.rsvp, true);
    await assert.rejects(active.rsvp('bob', 'bob@step.example', card.id, 'accepted'), /NOT_FOUND/);
    const after = await active.rsvp('alice', EMAIL, card.id, 'declined');
    assert.deepEqual(answers, [{ eventId: 'evt_20261130T070000Z', response: 'declined' }]);
    assert.equal(
      after.suggestions.find((s) => s.id === card.id),
      undefined,
      'the answered invitation leaves the feed',
    );
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});
