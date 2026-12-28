import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DOCUMENT_TOOLS,
  fieldExample,
  formFields,
  prepareDocument,
  literalSearch,
} from '../packages/harness-core/src/desktop-workflows.ts';
import { compileMedia, normalizeMedia } from '../packages/harness-core/vendor/desktop/internal-media.ts';
import { skillContext, type RegisteredSource } from '../packages/harness-core/src/skill-context.ts';
import { DESKTOP_BASELINE, DESKTOP_FEATURES } from '../packages/harness-core/src/desktop-reference.ts';
import type { Skill } from '../packages/harness-core/src/contracts.ts';
import { skillSupport } from '../scripts/harness-support.mjs';
import { dispatch } from '../supabase/functions/_shared/api.ts';
import type { Actor } from '../supabase/functions/_shared/runtime.ts';

test('all six document profiles retain source values and unresolved facts in a bounded consent-ready request', () => {
  assert.deepEqual(
    DOCUMENT_TOOLS.map((t) => t.id),
    ['tor', 'memo', 'letter', 'project', 'minutes', 'other'],
  );
  for (const tool of DOCUMENT_TOOLS)
    for (const variant of tool.variants) {
      const key = tool.fields[0].key;
      const work = prepareDocument(tool.id, { [key]: 'ข้อมูลสังเคราะห์' }, variant.id);
      assert.ok(work.draft.includes('ข้อมูลสังเคราะห์'));
      assert.ok(work.draft.includes('[รอยืนยัน:'));
      assert.ok(work.message.includes('USER_INPUT'));
      assert.ok(work.message.includes(tool.template));
      assert.equal(work.skillKey, tool.skill);
    }
  const tor = prepareDocument('tor', {}, 'service');
  assert.match(tor.message, /อุทยานวิทยาศาสตร์และเทคโนโลยี มหาวิทยาลัยเชียงใหม่/);
  assert.match(tor.message, /อาคาร A ชั้น 2 อาคารอำนวยการอุทยานวิทยาศาสตร์ภูมิภาค/);
  assert.throws(() => prepareDocument('tor', { invented: 'ข้อมูล' }, 'service'), /INVALID_DOCUMENT_FIELDS/);
  assert.throws(() => prepareDocument('memo', { subject: 'x'.repeat(6001) }, 'approval'), /INPUT_LIMIT/);
});
test('every document field carries a UI-only example that never leaks into prepared drafts or requests', () => {
  assert.equal(fieldExample('letter', 'subject', 'invitation'), 'ขอเชิญเข้าร่วมกิจกรรมแลกเปลี่ยนผลงาน');
  for (const tool of DOCUMENT_TOOLS) {
    for (const variant of tool.variants) {
      const prepared = prepareDocument(tool.id, {}, variant.id);
      for (const f of formFields(tool.id, variant.id)) {
        const example = fieldExample(tool.id, f.key, variant.id);
        assert.ok(
          example && example.trim().length > 0,
          `missing example for ${tool.id}.${variant.id}.${f.key}`,
        );
        assert.equal(prepared.draft.includes(example), false, `draft leaked example for ${tool.id}.${f.key}`);
        assert.equal(
          prepared.message.includes(example),
          false,
          `message leaked example for ${tool.id}.${f.key}`,
        );
      }
    }
  }
});
test('an invitation set travels beside the request: the AI is told only how many letters there are', () => {
  const recipients = ['ผู้รับสังเคราะห์หนึ่ง', 'ผู้รับสังเคราะห์สอง'].map((recipient) => ({
    number: '',
    recipient,
    position: '',
    seats: 2,
    status: 'pending' as const,
    confirmedSeats: 0,
    attendees: '',
  }));
  const values = { subject: 'งานสังเคราะห์', rsvpUrl: 'https://example.org/rsvp', venueUrl: '' };
  const work = prepareDocument('letter', values, 'invitation', 'source', recipients);
  assert.deepEqual(work.documentInvitation, { rsvpUrl: values.rsvpUrl, venueUrl: '', recipients });
  assert.match(work.message, /"letters": 2/);
  assert.match(work.message, /"invitedSeats": 4/);
  assert.doesNotMatch(work.message + work.draft, /ผู้รับสังเคราะห์|example\.org/);
  assert.equal(prepareDocument('letter', {}, 'external').documentInvitation, undefined);
  assert.throws(
    () => prepareDocument('letter', { rsvpUrl: 'javascript:alert(1)' }, 'invitation'),
    /INVALID_INVITATION_URL/,
  );
});
test('media keeps unsupported claims and unfinished guides out of copy-ready prompts', () => {
  const empty = compileMedia(normalizeMedia({ type: 'GUIDE', topic: 'ตัวอย่าง' }));
  assert.equal(empty.ready, false);
  assert.ok(empty.missing.includes('ขั้นตอนใช้งานจริง'));
  const prompt = compileMedia(
    normalizeMedia({ topic: 'งานตัวอย่าง', brief: 'ภาพประกอบสมมติ', content: 'ข้อความตัวอย่าง' }),
  );
  assert.equal(prompt.ready, true);
  assert.match(prompt.prompt, /#FFC709/);
  assert.match(prompt.prompt, /Never generate, redraw or imitate ANY logo/);
  assert.equal(compileMedia(normalizeMedia({ topic: '[รอยืนยัน]' })).ready, false);
});
test('Skill context retains full mandatory references, exposes missing sources and bounds working examples', () => {
  const skill: Skill = {
    id: 'synthetic',
    skill_key: 'sample',
    title: 'ทดสอบ',
    description: '',
    instructions: 'วิธีทำงาน',
    source_version: 'test',
    metadata: { required_source_keys: ['rule', 'missing'], support_source_keys: ['support'] },
  };
  const sources: RegisteredSource[] = [
    {
      source_key: 'rule',
      title: 'กฎ',
      body: 'กฎที่ต้องเก็บครบ '.repeat(500) + 'TAIL-MARKER',
      source_version: 'test',
      provenance: {},
    },
    {
      source_key: 'support',
      title: 'ตัวอย่าง',
      body: 'ข้อมูลตัวอย่าง '.repeat(1000),
      source_version: 'test',
      provenance: { kind: 'skill-support', path: 'skills/sample/templates/example.md' },
    },
  ];
  const context = skillContext(skill, sources, 'ข้อมูลตัวอย่าง');
  assert.match(context.parts.join('\n'), /TAIL-MARKER/);
  assert.match(context.parts.join('\n'), /ยังไม่มีต้นฉบับ: missing/);
  assert.match(context.parts.join('\n'), /ไม่ใช่ข้อกำหนดที่ได้รับอนุมัติ/);
  assert.match(context.parts.join('\n'), /แสดงข้อความบางส่วน/);
  assert.throws(
    () => skillContext(skill, [{ ...sources[0], body: 'ไทย '.repeat(60000) }], 'คำถาม'),
    /CONTEXT_LIMIT/,
  );
});
test('literal search escapes SQL wildcards and does not interpolate PostgREST expression syntax', () => {
  assert.equal(literalSearch('50%_\\,(x)'), '%50\\%\\_\\\\,(x)%');
  assert.throws(() => literalSearch(' '), /INVALID_REQUEST/);
});
test('support export excludes retired files and executable content and refuses symlinks and secrets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-support-'));
  try {
    await mkdir(join(root, 'skills/sample/references'), { recursive: true });
    const folder = join(root, 'skills/sample/references');
    await writeFile(join(folder, 'reference.md'), 'ข้อมูลสังเคราะห์');
    await writeFile(join(folder, 'restricted.md'), 'ห้ามนำเข้า');
    await writeFile(join(folder, 'run.js'), 'do not execute');
    const rows = await skillSupport(
      root,
      'skills/sample',
      new Set(['skills/sample/references/restricted.md']),
    );
    assert.deepEqual(
      rows.map((r) => r.path),
      ['skills/sample/references/reference.md'],
    );
    await symlink(join(root, 'outside'), join(folder, 'link.md'));
    await assert.rejects(skillSupport(root, 'skills/sample'), /SUPPORT_SYMLINK/);
    await rm(join(folder, 'link.md'));
    await writeFile(join(folder, 'secret.md'), 'sk-' + 's'.repeat(40));
    await assert.rejects(skillSupport(root, 'skills/sample'), /SECRET_DETECTED/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('Desktop inventory accounts for every recorded renderer module without importing its contents', async () => {
  const inventory = JSON.parse(await readFile('docs/desktop-inventory.json', 'utf8'));
  assert.equal(inventory.sourceCommit, DESKTOP_BASELINE.commit);
  assert.equal(inventory.modules.length, 91);
  assert.equal(new Set(DESKTOP_FEATURES.map((f) => f.id)).size, DESKTOP_FEATURES.length);
  for (const module of inventory.modules)
    assert.ok(
      module.features.every((id: string) =>
        DESKTOP_FEATURES.some((f) => f.id === id && f.sources.includes(module.path)),
      ),
    );
});
test('history API uses tenant-scoped user queries only and refuses membership before searching', async () => {
  const tenant = crypto.randomUUID(),
    session = crypto.randomUUID();
  let allowed = true;
  const calls: { table: string; filters: unknown[][] }[] = [];
  const actor = {
    user: { id: crypto.randomUUID() },
    service: new Proxy(
      {},
      {
        get() {
          throw new Error('must not use service access');
        },
      },
    ),
    userDb: {
      from(table: string) {
        const call = { table, filters: [] as unknown[][] };
        calls.push(call);
        const q = {
          select() {
            return q;
          },
          eq(...args: unknown[]) {
            call.filters.push(['eq', ...args]);
            return q;
          },
          ilike(...args: unknown[]) {
            call.filters.push(['ilike', ...args]);
            return q;
          },
          in() {
            return q;
          },
          order() {
            return q;
          },
          limit() {
            return q;
          },
          async maybeSingle() {
            return { data: allowed ? { role: 'member', active: true } : null, error: null };
          },
          then(resolve: (value: unknown) => unknown) {
            return Promise.resolve({
              data: table === 'messages' ? [{ session_id: session }] : [{ id: session }],
              error: null,
            }).then(resolve);
          },
        };
        return q;
      },
    },
  } as unknown as Actor;
  const rows = await dispatch(actor, 'session.search', { tenant, query: '50%' }, () => undefined);
  assert.equal(rows.length, 1);
  for (const call of calls) assert.ok(call.filters.some((f) => f[1] === 'tenant_id' && f[2] === tenant));
  assert.ok(
    calls
      .filter((c) => c.filters.some((f) => f[0] === 'ilike'))
      .every((c) => c.filters.some((f) => f[0] === 'ilike' && f[2] === '%50\\%%')),
  );
  calls.length = 0;
  allowed = false;
  await assert.rejects(
    dispatch(actor, 'session.search', { tenant, query: 'private' }, () => undefined),
    /ACCESS_DENIED/,
  );
  assert.deepEqual(
    calls.map((c) => c.table),
    ['tenant_members'],
  );
});
test('document tools offer every Desktop kind, attachment role and invitation field', () => {
  const kinds = (id: string) => DOCUMENT_TOOLS.find((t) => t.id === id)!.variants.map((v) => v.id);
  assert.deepEqual(kinds('tor'), [
    'service',
    'goods',
    'construction',
    'consulting',
    'design',
    'supervision',
    'computer',
  ]);
  assert.deepEqual(kinds('project'), ['proposal', 'policy', 'problem', 'innovation', 'logframe']);
  assert.deepEqual(kinds('other'), ['report', 'announcement', 'order', 'certificate', 'agreement', 'custom']);
  const project = prepareDocument('project', { title: 'โครงการสังเคราะห์' }, 'logframe');
  assert.equal(project.documentVariant, 'logframe');
  assert.match(project.message, /Logframe 4×4/);
  const other = prepareDocument('other', { kind: 'สรุปผลสังเคราะห์' }, 'custom');
  assert.equal(other.skillKey, 'thai-official-documents');
  assert.match(other.message, /other-document-draft\.md/);
  assert.throws(() => prepareDocument('project', {}, 'invented'), /INVALID_DOCUMENT_VARIANT/);
  // An attached agency form gives structure only; a source attachment is checked against the form.
  assert.match(
    prepareDocument('memo', {}, 'approval', 'template').message,
    /ไฟล์ที่แนบเป็นแบบฟอร์ม\/ตัวอย่าง/,
  );
  assert.match(prepareDocument('memo', {}, 'approval').message, /ไฟล์ที่แนบเป็นต้นเรื่องของงานนี้/);
  const keys = (variant: string) => formFields('letter', variant).map((f) => f.key);
  assert.ok(keys('invitation').includes('rsvpDeadline'));
  assert.ok(!keys('external').includes('rsvpDeadline'));
  assert.ok(!prepareDocument('letter', {}, 'external').draft.includes('วันปิดตอบรับ'));
  assert.ok(!prepareDocument('letter', {}, 'invitation').draft.includes('ลิงก์'));
});
