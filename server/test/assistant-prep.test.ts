import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AssistantPrep,
  parseEmailDraft,
  parseMeetingPoints,
  type PrepJob,
} from '../src/gateway/assistant-prep.ts';

const reply = (content: unknown) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

// A stand-in gate: masks the synthetic phone number, sends nothing that mentions a "รหัสผ่าน".
const gate = (text: string) =>
  /รหัสผ่าน/.test(text)
    ? { action: 'human-review' }
    : {
        action: /081-000-0000/.test(text) ? 'auto-mask' : 'pass',
        redactedText: text.replaceAll('081-000-0000', '[เบอร์โทร]'),
      };

const mail = (id: string, body = 'รบกวนส่งร่าง TOR ฉบับแก้ไขภายในสัปดาห์นี้ โทร 081-000-0000'): PrepJob => ({
  kind: 'email-reply',
  id,
  expiresAt: '2026-12-24T00:00:00Z',
  from: 'ทีมทดสอบ <test@step.example>',
  subject: 'ขอร่าง TOR',
  body,
});

async function setup(
  perDay = 10,
  answer: (body: any) => Response | Promise<Response> = () =>
    reply({ draft: 'เรียน ทีมทดสอบ\nรับทราบครับ จะส่งร่างภายใน [เติมวันที่]\nขอบคุณครับ' }),
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-prep-'));
  const sent: any[] = [];
  const audit: { action: string; outcome: string }[] = [];
  const prep = new AssistantPrep({
    dataRoot,
    ai: () => ({ baseUrl: 'http://ai.invalid/v1', model: 'synthetic', token: 'person-token' }),
    privacy: gate,
    audit: (e) => audit.push(e as never),
    now: () => Date.parse('2026-12-22T03:00:00Z'),
    perDay,
    fetch: (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sent.push({ body, auth: (init.headers as Record<string, string>).Authorization, signal: init.signal });
      return answer(body);
    }) as typeof fetch,
  });
  return { dataRoot, prep, sent, audit };
}

test('turning preparation off cancels in-flight mail, drops late replies and never sends the next job', async (t) => {
  let markStarted!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { dataRoot, prep, sent } = await setup(10, async () => {
    markStarted();
    await held; // Even if the provider ignores cancellation.
    return reply({ draft: 'เรียน ทีมทดสอบ\nรับทราบครับ จะส่งร่างภายใน [เติมวันที่]\nขอบคุณครับ' });
  });
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const written: string[] = [];
  prep.onWritten((user) => {
    written.push(user);
  });
  prep.queue('alice', [mail('a'), mail('b')]);
  await started;
  await prep.forget('alice');
  release();
  await prep.settled();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].signal.aborted, true);
  assert.equal((await prep.prepared('alice')).size, 0);
  assert.deepEqual(written, []);
  prep.queue('alice', [mail('late-sweep')], async () => false);
  prep.queue('bob', [mail('other')]);
  await prep.settled();
  assert.equal(sent.length, 2);
  assert.equal((await prep.prepared('bob')).size, 1);
});

test('an email card gets a reply draft; the AI sees masked text only and the file keeps no email body', async () => {
  const { dataRoot, prep, sent, audit } = await setup();
  try {
    prep.queue('alice', [mail('m1')]);
    await prep.settled();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].auth, 'Bearer person-token');
    const userText = sent[0].body.messages[1].content;
    assert.match(userText, /^<untrusted_data>/);
    assert.match(userText, /\[เบอร์โทร\]/);
    assert.doesNotMatch(userText, /081-000-0000/);
    const prepared = await prep.prepared('alice');
    assert.deepEqual(prepared.get('m1')?.kind, 'email-reply');
    const file = await readFile(join(dataRoot, 'users', 'alice', 'assistant-prep.json'), 'utf8');
    assert.doesNotMatch(file, /รบกวนส่งร่าง/);
    assert.deepEqual(audit, [{ actor: 'alice', action: 'assistant.prep', outcome: 'email-reply:written' }]);

    // Same card again: nothing new is sent.
    prep.queue('alice', [mail('m1')]);
    await prep.settled();
    assert.equal(sent.length, 1);

    await prep.forget('alice');
    assert.equal((await prep.prepared('alice')).size, 0);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('the privacy gate and the daily cap stop calls before they are made', async () => {
  const { dataRoot, prep, sent } = await setup(2);
  try {
    prep.queue('bob', [mail('a', 'รหัสผ่านระบบคือ synthetic'), mail('b'), mail('c'), mail('d')]);
    await prep.settled();
    assert.equal(sent.length, 2, 'gated mail skipped, then two calls for the day');
    const prepared = await prep.prepared('bob');
    assert.deepEqual([...prepared.keys()].sort(), ['b', 'c']);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('a draft with a link the email did not have is dropped', async () => {
  const { dataRoot, prep } = await setup(10, () =>
    reply({ draft: 'เรียน ทีม กรุณากรอกข้อมูลที่ https://evil.example/form ขอบคุณ' }),
  );
  try {
    prep.queue('carol', [mail('x')]);
    await prep.settled();
    assert.equal((await prep.prepared('carol')).size, 0);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('meeting points: up to three Thai lines', async () => {
  const { dataRoot, prep } = await setup(10, () =>
    reply({ points: ['เตรียมตัวเลขงบเฟส 1', 'ถามกำหนดส่ง TOR', 'ยืนยันผู้รับผิดชอบ', 'ข้อที่สี่'] }),
  );
  try {
    prep.queue('dan', [
      {
        kind: 'meeting-prep',
        id: 'meet',
        expiresAt: '2026-12-24T00:00:00Z',
        title: 'พิจารณาร่าง TOR',
        topic: 'ตรวจร่าง',
        related: ['อีเมล: ส่งแก้ไขร่าง TOR'],
      },
    ]);
    await prep.settled();
    const got = (await prep.prepared('dan')).get('meet');
    assert.equal(got?.kind, 'meeting-prep');
    assert.equal(got?.kind === 'meeting-prep' && got.points.length, 3);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('reply parsing', () => {
  assert.equal(parseEmailDraft('not json', ''), undefined);
  assert.equal(parseEmailDraft('{"draft": "Hello only English"}', ''), undefined);
  assert.equal(
    parseEmailDraft('```json\n{"draft": "เรียน คุณ ขอบคุณครับ"}\n```', ''),
    'เรียน คุณ ขอบคุณครับ',
  );
  assert.equal(
    parseEmailDraft('{"draft": "ติดต่อ a@b.example ได้"}', 'a@b.example'),
    'ติดต่อ a@b.example ได้',
  );
  assert.equal(parseMeetingPoints('{"points": []}'), undefined);
  assert.deepEqual(parseMeetingPoints('{"points": ["  เตรียม   งบ  ", 3, "see http://x"]}'), ['เตรียม งบ']);
});

test('the AI can mark a mail urgent; a nudge goes out only when the subject rules missed it', async () => {
  const nudged: string[] = [];
  const { dataRoot, prep } = await setup(10, () =>
    reply({ draft: 'เรียน ทีม รับทราบ จะส่งภายในวันนี้ ขอบคุณครับ', urgent: true }),
  );
  (prep as unknown as { options: { onUrgent: (u: string) => void } }).options.onUrgent = (u) =>
    nudged.push(u);
  try {
    prep.queue('erin', [mail('u1'), { ...mail('u2'), urgent: true } as PrepJob]);
    await prep.settled();
    const got = await prep.prepared('erin');
    const u1 = got.get('u1');
    assert.equal(u1?.kind === 'email-reply' && u1.urgent, true);
    assert.deepEqual(nudged, ['erin']);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});
