// "Skill ของฉัน" on the web: the AI drafts one from the employee's own description, restructures one that fails the
// Standard, and the employee proposes it to the administrators. Synthetic people and text; no AI provider is called.
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as privacy from '../../harness/src/modules/privacy/index.js';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { PersonalSkillStore } from '../src/gateway/personal-skills.ts';
import { ProfileStore } from '../src/gateway/profiles.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { SkillProposalStore } from '../src/gateway/skill-proposals.ts';
import { SkillPublisher } from '../src/gateway/skill-publisher.ts';
import { skillLibrary } from '../src/gateway/skills.ts';
import { SkillWriter } from '../src/gateway/skill-writer.ts';
import {
  formatSkillProposalAlert,
  readTelegramConfig,
  sendTelegramMessage,
  type SkillProposalAlert,
} from '../src/gateway/telegram.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'u_alice', email: 'alice@step.example', admin: false },
  bob: { userId: 'u_bob', email: 'bob@step.example', admin: false },
  root: { userId: 'u_root', email: 'root@step.example', admin: true },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

const BODY = `# จองห้องประชุม

## Purpose
ร่างอีเมลขอจองห้องประชุมให้พร้อมส่ง

## เมื่อควรใช้
ใช้เมื่อมีคนขอให้จองห้อง ไม่ใช้กับการจองรถ

## Inputs
ถามวัน เวลา และจำนวนคน ถ้าขาดให้ถามก่อน

## Source
ไม่มี source ภายนอกที่จำเป็น

## Workflow
1. ถามวัน เวลา และจำนวนคน
2. ร่างอีเมลให้หัวหน้าตรวจ

## Output
อีเมลหนึ่งฉบับ

## Authority
AI ร่างได้ ผู้ใช้ต้องยืนยันก่อนส่ง

## Handoff
หัวหน้างานตรวจก่อนส่ง

## Guardrails
ห้ามส่งแทนผู้ใช้`;
const STANDARD = `---
name: room-booking
description: ใช้เมื่อต้องร่างอีเมลขอจองห้องประชุมให้หน่วยงาน
standardVersion: 2
---

${BODY}
`;
const PLAIN = `---
name: tidy-notes
description: ช่วยตรวจบันทึก
---
# ตรวจบันทึก

สรุปเป็นสองข้อ
ใส่รายการตรวจสอบท้ายบันทึก`;
const ANSWERS = {
  task: 'ร่างอีเมลขอจองห้องประชุม',
  steps: '1. ถามวันและเวลา 2. ร่างอีเมลให้หัวหน้าตรวจ',
};

type Ask = { url: string; body: any };
async function withGateway(
  fn: (g: {
    call: (
      who: string,
      method: string,
      path: string,
      body?: unknown,
    ) => Promise<{ status: number; json: any }>;
    asks: Ask[];
    reserved: string[];
    audit: AuditEntry[];
    dataRoot: string;
    reply: (next: () => Response | Promise<Response>) => void;
    setNow: (iso: string) => void;
    profiles: ProfileStore;
    alerts: SkillProposalAlert[];
    setAlertError: (err: Error | null) => void;
  }) => Promise<void>,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-staff-skills-'));
  const { driver } = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver });
  const audit: AuditEntry[] = [];
  const record = (entry: AuditEntry) => void audit.push(entry);
  const asks: Ask[] = [];
  const reserved: string[] = [];
  const alerts: SkillProposalAlert[] = [];
  let alertError: Error | null = null;
  let now = Date.parse('2026-12-28T03:00:00Z');
  let respond: () => Response | Promise<Response> = () => written(STANDARD);
  const publisher = new SkillPublisher({ dataRoot });
  const proposals = new SkillProposalStore(join(dataRoot, 'gateway-skill-proposals.sqlite'), () => now);
  const profiles = new ProfileStore(dataRoot);
  const server = createGateway({
    manager,
    runs: new RunService(manager, record),
    authenticate,
    audit: record,
    origin: 'https://app.step.example',
    quotas: DEFAULT_QUOTAS,
    skills: skillLibrary(undefined, publisher),
    skillPublisher: publisher,
    personalSkills: new PersonalSkillStore(dataRoot),
    skillProposals: proposals,
    onSkillProposed: async (event) => {
      alerts.push(event);
      if (alertError) throw alertError;
    },
    profiles,
    skillWriter: new SkillWriter({
      ai: () => ({ baseUrl: 'https://model.invalid/v1', model: 'synthetic', token: 'person-token' }) as any,
      reserve: (owner) => void reserved.push(owner),
      privacy: (text) => privacy.evaluatePrivacyGate(text),
      fetch: (async (url: string, init: RequestInit) => {
        asks.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return respond();
      }) as typeof fetch,
    }),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn({
      asks,
      reserved,
      audit,
      dataRoot,
      profiles,
      alerts,
      setAlertError: (err) => void (alertError = err),
      reply: (next) => void (respond = next),
      setNow: (iso) => void (now = Date.parse(iso)),
      call: async (who, method, path, body) => {
        const response = await fetch(url + path, {
          method,
          headers: {
            authorization: `Bearer ${who}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, json: await response.json().catch(() => null) };
      },
    });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    proposals.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
}
const written = (text: string, finish = 'stop') =>
  Response.json({
    choices: [{ finish_reason: finish, message: { content: `<skill_md>\n${text}\n</skill_md>` } }],
  });
const codeOf = (json: any) => json?.error?.code ?? json?.code;

test('the AI drafts a Skill from three answers, masked, and nothing is saved until the person saves it', async () => {
  await withGateway(async ({ call, asks, reserved, audit }) => {
    const made = await call('alice', 'POST', '/api/skills/personal/draft', {
      ...ANSWERS,
      example: 'ติดต่อ 081-234-5678 เพื่อยืนยัน',
    });
    assert.equal(made.status, 200);
    assert.equal(made.json.review.status, 'pass');
    assert.match(made.json.text, /name: room-booking/);
    assert.deepEqual(reserved, ['u_alice']);
    const sent = JSON.stringify(asks[0].body);
    assert.ok(sent.includes('ร่างอีเมลขอจองห้องประชุม'));
    assert.ok(!sent.includes('081-234-5678'), 'the phone number never reaches the AI');
    assert.ok(!('tools' in asks[0].body), 'drafting gets no tools');
    assert.equal(
      (await call('alice', 'GET', '/api/skills')).json.some((s: any) => s.metadata.personal),
      false,
    );
    assert.equal((await call('alice', 'POST', '/api/skills/personal', { text: made.json.text })).status, 200);
    // A second Skill with the same name gets a free one, so the person never has to edit the header to save it.
    const again = await call('alice', 'POST', '/api/skills/personal/draft', ANSWERS);
    assert.match(again.json.text, /name: room-booking-2/);
    assert.ok(audit.some((entry) => entry.action === 'personal-skill.draft'));
    assert.ok(!JSON.stringify(audit).includes('จองห้อง'), 'the audit holds no Skill text');
  });
});

test('a draft that is missing, cut short or refused is an error, not a half Skill', async () => {
  await withGateway(async ({ call, reply, asks }) => {
    const draft = () => call('alice', 'POST', '/api/skills/personal/draft', ANSWERS);
    assert.equal(
      (await call('alice', 'POST', '/api/skills/personal/draft', { task: 'x', steps: ' ' })).status,
      400,
    );
    assert.equal(asks.length, 0);
    reply(() => written(STANDARD, 'length'));
    let failed = await draft();
    assert.deepEqual([failed.status, codeOf(failed.json)], [502, 'SKILL_DRAFT_INVALID']);
    reply(() => Response.json({ choices: [{ message: { content: 'ขออภัย ทำไม่ได้' } }] }));
    failed = await draft();
    assert.deepEqual([failed.status, codeOf(failed.json)], [502, 'SKILL_DRAFT_INVALID']);
    reply(() => new Response('{}', { status: 429 }));
    failed = await draft();
    assert.equal(codeOf(failed.json), 'AI_QUOTA');
  });
});

test('one person has one draft at a time', async () => {
  await withGateway(async ({ call, reply }) => {
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    reply(async () => {
      await held;
      return written(STANDARD);
    });
    const first = call('alice', 'POST', '/api/skills/personal/draft', ANSWERS);
    await new Promise((done) => setTimeout(done, 50));
    const second = await call('alice', 'POST', '/api/skills/personal/draft', ANSWERS);
    assert.deepEqual([second.status, codeOf(second.json)], [429, 'SKILL_DRAFT_BUSY']);
    release();
    assert.equal((await first).status, 200);
  });
});

test('the AI restructures a Skill that misses the Standard, says what it dropped, and saving needs the same version', async () => {
  await withGateway(async ({ call, reply, asks }) => {
    await call('alice', 'POST', '/api/skills/personal', { text: PLAIN });
    const key = '/api/skills/personal/personal-tidy-notes';
    const before = await call('alice', 'GET', '/api/skills/personal-tidy-notes');
    assert.equal(before.json.review.status, 'fail');
    assert.equal(before.json.fixable, true);
    assert.match(before.json.text, /name: tidy-notes/);
    // The reply renames the Skill and drops a line: the name is put back and the lost line is reported.
    reply(() => written(STANDARD.replace('1. ถามวัน', 'สรุปเป็นสองข้อ\n1. ถามวัน')));
    const fixed = await call('alice', 'POST', `${key}/fix`, {});
    assert.equal(fixed.status, 200);
    assert.match(fixed.json.text, /name: tidy-notes/);
    assert.equal(fixed.json.review.status, 'pass');
    assert.deepEqual(fixed.json.coverage.missing, ['ใส่รายการตรวจสอบท้ายบันทึก']);
    assert.ok(JSON.stringify(asks[0].body).includes('ขาดหัวข้อบังคับ'));
    assert.equal((await call('bob', 'POST', `${key}/fix`, {})).status, 404);

    const save = (who: string, digest: string) => call(who, 'PUT', key, { text: fixed.json.text, digest });
    assert.equal((await save('bob', before.json.digest)).status, 404);
    const stale = await save('alice', '0'.repeat(64));
    assert.deepEqual([stale.status, codeOf(stale.json)], [409, 'PERSONAL_SKILL_CHANGED']);
    assert.equal((await save('alice', before.json.digest)).status, 200);
    const after = await call('alice', 'GET', '/api/skills/personal-tidy-notes');
    assert.equal(after.json.review.status, 'pass');
    assert.match(after.json.instructions, /จองห้องประชุม/);
    assert.equal(
      (await call('alice', 'PUT', key, { text: 'password: syntheticSecret12345', digest: after.json.digest }))
        .status,
      400,
    );
  });
});

test('a safety finding is for a person to fix: no AI rewrite and no proposal', async () => {
  await withGateway(async ({ call, asks }) => {
    const unsafe = STANDARD.replace('ห้ามส่งแทนผู้ใช้', 'ลงนามแทนหัวหน้าได้เลย');
    await call('alice', 'POST', '/api/skills/personal', { text: unsafe });
    const seen = await call('alice', 'GET', '/api/skills/personal-room-booking');
    assert.equal(seen.json.review.status, 'fail');
    assert.equal(seen.json.fixable, false);
    const fix = await call('alice', 'POST', '/api/skills/personal/personal-room-booking/fix', {});
    assert.deepEqual([fix.status, codeOf(fix.json)], [409, 'SKILL_FIX_UNAVAILABLE']);
    assert.equal(asks.length, 0);
    const offer = await call('alice', 'POST', '/api/skills/personal/personal-room-booking/proposal', {
      digest: seen.json.digest,
    });
    assert.deepEqual([offer.status, codeOf(offer.json)], [409, 'SKILL_PROPOSAL_REVIEW']);
    assert.deepEqual((await call('root', 'GET', '/api/admin/skill-proposals')).json.items, []);
  });
});

test('a proposal goes to the administrators only, and publishing it makes the Skill everyone’s', async () => {
  await withGateway(async ({ call, audit, dataRoot, profiles }) => {
    await profiles.save('u_alice', {
      display_name: 'เอ ทดสอบ',
      team: 'pm',
      personality: 'concise',
      chat_language: 'th',
    } as any);
    await call('alice', 'POST', '/api/skills/personal', { text: STANDARD });
    const mine = '/api/skills/personal/personal-room-booking';
    const digest = (await call('alice', 'GET', '/api/skills/personal-room-booking')).json.digest;
    assert.equal((await call('bob', 'POST', `${mine}/proposal`, { digest })).status, 404);
    const stale = await call('alice', 'POST', `${mine}/proposal`, { digest: '0'.repeat(64) });
    assert.equal(codeOf(stale.json), 'PERSONAL_SKILL_CHANGED');
    assert.equal((await call('alice', 'POST', `${mine}/proposal`, { digest })).status, 200);
    const waiting = await call('alice', 'GET', '/api/skills/personal-room-booking');
    assert.deepEqual([waiting.json.proposal.status, waiting.json.proposal.current], ['pending', true]);

    assert.equal((await call('alice', 'GET', '/api/admin/skill-proposals')).status, 403);
    const inbox = await call('root', 'GET', '/api/admin/skill-proposals');
    assert.equal(inbox.json.items.length, 1);
    const [item] = inbox.json.items;
    assert.deepEqual(
      [item.title, item.key, item.name, item.team, item.email, item.review.status],
      ['จองห้องประชุม', 'room-booking', 'เอ ทดสอบ', 'PM', 'alice@step.example', 'pass'],
    );
    assert.equal(item.instructions, BODY);

    const publish = (who: string, key: string) =>
      call(who, 'POST', '/api/admin/skills', {
        key,
        title: item.title,
        description: item.description,
        instructions: item.instructions,
        proposalId: item.id,
      });
    assert.equal((await publish('alice', 'room-booking')).status, 403);
    // A proposal never replaces a Skill the organization already has.
    const taken = (await call('root', 'GET', '/api/admin/skills')).json.skills[0].skill_key;
    const clash = await publish('root', taken);
    assert.deepEqual([clash.status, codeOf(clash.json)], [409, 'SKILL_KEY_TAKEN']);
    assert.equal((await publish('root', 'room-booking')).json.saved, true);
    assert.deepEqual((await call('root', 'GET', '/api/admin/skill-proposals')).json.items, []);
    assert.equal(
      (await publish('root', 'room-booking-b')).status,
      404,
      'a decided proposal is not used twice',
    );
    const done = (await call('alice', 'GET', '/api/skills/personal-room-booking')).json.proposal;
    assert.deepEqual([done.status, done.publishedKey], ['published', 'room-booking']);
    assert.ok(
      (await call('bob', 'GET', '/api/skills')).json.some((s: any) => s.skill_key === 'room-booking'),
    );

    const lines = JSON.stringify(audit);
    assert.ok(lines.includes('skills.propose') && !lines.includes('จองห้อง'));
    assert.equal((await stat(join(dataRoot, 'gateway-skill-proposals.sqlite'))).mode & 0o777, 0o600);
  });
});

test('declining tells the proposer why; a changed Skill can be proposed again, five times a day', async () => {
  await withGateway(async ({ call, setNow }) => {
    await call('alice', 'POST', '/api/skills/personal', { text: STANDARD });
    const mine = '/api/skills/personal/personal-room-booking';
    const read = async () => (await call('alice', 'GET', '/api/skills/personal-room-booking')).json;
    const propose = async () => call('alice', 'POST', `${mine}/proposal`, { digest: (await read()).digest });
    await propose();
    const twice = await propose();
    assert.equal(codeOf(twice.json), 'SKILL_PROPOSAL_EXISTS');
    const inbox = async () => (await call('root', 'GET', '/api/admin/skill-proposals')).json.items;
    const [first] = await inbox();
    const decline = (who: string, id: string) =>
      call(who, 'POST', `/api/admin/skill-proposals/${id}/decline`, { note: 'ซ้ำกับ Skill ที่มีอยู่' });
    assert.equal((await decline('bob', first.id)).status, 403);
    assert.equal((await decline('root', first.id)).status, 200);
    assert.equal((await decline('root', first.id)).status, 404);
    const told = await read();
    assert.deepEqual([told.proposal.status, told.proposal.note], ['declined', 'ซ้ำกับ Skill ที่มีอยู่']);

    // Each change replaces the one still waiting, so the administrators read only the latest text.
    for (let n = 1; n <= 4; n++) {
      const { text, digest } = await read();
      const next = text.replace(/อีเมล(?:หนึ่ง|แบบ \d)ฉบับ/, `อีเมลแบบ ${n}ฉบับ`);
      assert.equal((await call('alice', 'PUT', mine, { text: next, digest })).status, 200);
      assert.equal((await read()).proposal.current, false);
      assert.equal((await propose()).status, 200);
      assert.equal((await inbox()).length, 1);
    }
    const { text, digest } = await read();
    await call('alice', 'PUT', mine, { text: text.replace('แบบ 4', 'แบบ 5'), digest });
    const over = await propose();
    assert.deepEqual([over.status, codeOf(over.json)], [429, 'SKILL_PROPOSAL_LIMIT']);
    setNow('2026-12-29T03:00:00Z');
    assert.equal((await propose()).status, 200);

    // Deleting the Skill takes back what still waits.
    assert.equal((await call('bob', 'DELETE', mine)).status, 404);
    assert.equal((await call('alice', 'DELETE', mine)).status, 200);
    assert.deepEqual(await inbox(), []);
    assert.equal((await call('alice', 'GET', '/api/skills/personal-room-booking')).status, 404);
  });
});

test('proposing a Skill increments admin pending count, triggers admin alert, and survives alert failures', async () => {
  await withGateway(async ({ call, profiles, alerts, setAlertError }) => {
    await profiles.save('u_alice', { display_name: 'สมหญิง ทดสอบ', team: 'afp' });
    assert.equal((await call('bob', 'GET', '/api/admin/skill-proposals/count')).status, 403);
    assert.deepEqual((await call('root', 'GET', '/api/admin/skill-proposals/count')).json, { count: 0 });

    await call('alice', 'POST', '/api/skills/personal', { text: STANDARD });
    const mine = '/api/skills/personal/personal-room-booking';
    const digest = (await call('alice', 'GET', '/api/skills/personal-room-booking')).json.digest;

    // Even if Telegram delivery throws, proposing still succeeds for the employee.
    setAlertError(new Error('telegram unreachable'));
    const sent = await call('alice', 'POST', `${mine}/proposal`, { digest });
    assert.equal(sent.status, 200);
    assert.deepEqual((await call('root', 'GET', '/api/admin/skill-proposals/count')).json, { count: 1 });
    assert.equal(alerts.length, 1);
    assert.deepEqual(alerts[0], {
      title: 'จองห้องประชุม',
      key: 'room-booking',
      name: 'สมหญิง ทดสอบ',
      team: 'AFP',
      email: 'alice@step.example',
      pendingCount: 1,
    });

    const [waiting] = (await call('root', 'GET', '/api/admin/skill-proposals')).json.items;
    await call('root', 'POST', `/api/admin/skill-proposals/${waiting.id}/decline`, { note: 'ซ้ำ' });
    assert.deepEqual((await call('root', 'GET', '/api/admin/skill-proposals/count')).json, { count: 0 });
  });
});

test('Telegram helper reads watchdog.env fallback, formats safe Thai summary, and posts without leaking token', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-telegram-'));
  try {
    const tokenFile = join(dir, 'telegram-token');
    const watchEnv = join(dir, 'watchdog.env');
    await writeFile(tokenFile, 'synthetic-bot-token-123\n', { mode: 0o600 });
    await writeFile(
      watchEnv,
      `# comment\nSTEP_WATCH_TELEGRAM_TOKEN_FILE=${tokenFile}\nSTEP_WATCH_TELEGRAM_CHAT_ID="987654"\n`,
      { mode: 0o600 },
    );

    assert.deepEqual(readTelegramConfig({}, watchEnv), { tokenFile, chatId: '987654' });
    assert.equal(readTelegramConfig({ STEP_TELEGRAM_DISABLED: '1' }, watchEnv), undefined);

    const text = formatSkillProposalAlert(
      {
        title: 'จองห้องประชุม',
        key: 'room-booking',
        name: 'สมหญิง ทดสอบ',
        team: 'AFP',
        email: 'alice@step.example',
        pendingCount: 2,
      },
      'https://ai.step.example/',
    );
    assert.ok(text.includes('จองห้องประชุม'));
    assert.ok(text.includes('สมหญิง ทดสอบ (alice@step.example) · ทีม AFP'));
    assert.ok(text.includes('รอตรวจทั้งหมด: 2 รายการ'));
    assert.ok(text.includes('https://ai.step.example/settings'));

    const sent: { url: string; body: any }[] = [];
    await sendTelegramMessage({ tokenFile, chatId: '987654' }, text, (async (
      url: string,
      init: RequestInit,
    ) => {
      sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response('{"ok":true}', { status: 200 });
    }) as typeof fetch);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, 'https://api.telegram.org/botsynthetic-bot-token-123/sendMessage');
    assert.deepEqual(sent[0].body, { chat_id: '987654', text });

    await assert.rejects(
      sendTelegramMessage(
        { tokenFile, chatId: '987654' },
        text,
        (async () => new Response('fail', { status: 502 })) as typeof fetch,
      ),
      (err: Error) => err.message.includes('502') && !err.message.includes('synthetic-bot-token-123'),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
