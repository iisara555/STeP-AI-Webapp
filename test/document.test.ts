import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chatSystem,
  documentContext,
  documentOutputTokens,
  pointerTargets,
  turnDocumentTool,
} from '../packages/harness-core/src/document-context.ts';
import { skillContext, type RegisteredSource } from '../packages/harness-core/src/skill-context.ts';
import { SYSTEM_RULES, estimateTextTokens } from '../packages/harness-core/src/index.ts';
import type { Skill } from '../packages/harness-core/src/contracts.ts';
import { aiService } from '../supabase/functions/_shared/ai.ts';
import { processOne } from '../supabase/functions/_shared/worker.ts';
import { documentTool } from '../packages/harness-core/vendor/desktop/document-tools.ts';

const support = (key: string, path: string, body: string): RegisteredSource => ({
  source_key: key,
  title: path.split('/').slice(-2).join('/'),
  body,
  source_version: 'synthetic',
  provenance: { kind: 'skill-support', path },
});
const central = support(
  'support-central',
  'skills/common/thai-official-documents/templates/tor-16-sections-template.md',
  '# Working template — synthetic sixteen sections',
);
const pointer = support(
  'support-pointer',
  'skills/pm/tor-government-writing/templates/tor-16-sections-template.md',
  '# แม่แบบ TOR — ใช้แหล่งกลางเดียว\nแม่แบบอยู่ที่ [กลาง](../../../common/thai-official-documents/templates/tor-16-sections-template.md)',
);
const checks = support(
  'support-checks',
  'skills/common/thai-official-documents/references/drafting-checks.md',
  '# synthetic drafting checks',
);
const registered = [central, pointer, checks];
const skill = (key: string, support: string[] = []): Skill =>
  ({
    id: key,
    skill_key: key,
    title: key,
    description: '',
    instructions: `synthetic instructions for ${key}`,
    metadata: { support_source_keys: support, required_source_keys: [] },
    source_version: 'synthetic',
  }) as unknown as Skill;
const skills = [skill('tor-government-writing', ['support-pointer']), skill('thai-official-documents')];

test('a pointer file resolves to the central copy it names', () => {
  assert.deepEqual(pointerTargets(pointer, registered), [central]);
  assert.deepEqual(pointerTargets(central, registered), []);
});

test('TOR drafting loads the supporting Skill, the real template and references, and names what is missing', () => {
  const { parts, sources } = documentContext('tor', skills, registered);
  const text = parts.join('\n');
  assert.match(text, /Skill ร่วม .*thai-official-documents/);
  assert.match(text, /synthetic instructions for thai-official-documents/);
  assert.match(text, /synthetic sixteen sections/);
  assert.match(text, /synthetic drafting checks/);
  assert.ok(sources.some((s) => s.id === 'support-central'));
  // References the Harness pack does not contain stay visible gaps for the review, never invented content.
  assert.match(text, /ยังไม่มีในระบบ: .*thai-layout\.md/);
});

test('a Skill pointer file brings its central copy into context', () => {
  const { parts } = skillContext(skills[0], registered, 'ร่าง TOR');
  assert.match(parts.join('\n'), /synthetic sixteen sections/);
});

test('the drafting contract sits between organization rules and personal preferences', () => {
  const system = chatSystem(SYSTEM_RULES, 'tor', 'Personal preferences (synthetic)');
  assert.ok(system.startsWith(SYSTEM_RULES));
  assert.ok(system.indexOf('<document_tool_contract>') < system.indexOf('Personal preferences'));
  assert.match(system, /Return exactly two separate blocks: <document_draft>/);
  assert.match(system, /อุทยานวิทยาศาสตร์และเทคโนโลยี มหาวิทยาลัยเชียงใหม่/);
  assert.match(system, /อาคาร A ชั้น 2 อาคารอำนวยการอุทยานวิทยาศาสตร์ภูมิภาค/);
  assert.equal(chatSystem(SYSTEM_RULES), SYSTEM_RULES);
});

test('longer document answers never cost more than the run reserved', () => {
  for (const [reserved, input, output] of [
    [7, 75, 375],
    [12, 150, 750],
    [3, 30, 250],
  ]) {
    const tokens = documentOutputTokens(reserved, input, output);
    assert.ok(tokens >= 4096 && tokens <= 8192);
    if (tokens > 4096) assert.ok(Math.ceil((32000 * input + tokens * output) / 1_000_000) <= reserved);
  }
  assert.equal(documentOutputTokens(7, 75, 375), 8192);
  assert.equal(documentOutputTokens(0, 0, 0), 4096);
});

const draft = [
  '<document_draft>',
  '# ขอบเขตของงาน',
  '</document_draft>',
  '<document_review>',
  'ตรวจ',
  '</document_review>',
].join('\n');
/** One queued TOR job through the real worker, with a mocked database and Gemini. */
async function runTor(
  sources: RegisteredSource[],
  jobSkills: Skill[],
  message = 'ร่าง TOR (จ้างงาน / บริการ) งบประมาณ [รอยืนยัน]',
  { authority = '', documentTool = 'tor' as string | null } = {},
) {
  const values: Record<string, string> = {
    GEMINI_API_KEY: 'synthetic-gemini-value',
    GEMINI_MODEL: 'gemini-synthetic-flash',
    WORKER_SECRET: 'synthetic-worker-value',
    SUPABASE_URL: 'https://synthetic.supabase.co',
    SUPABASE_SECRET_KEY: 'synthetic-service-value',
  };
  const env = (key: string) => values[key];
  let generation: Record<string, any> | undefined;
  const finished: Record<string, any>[] = [];
  const fetcher = (async (url, init) => {
    const target = new URL(String(url));
    if (target.pathname.endsWith('/rpc/claim_run'))
      return Response.json({
        id: crypto.randomUUID(),
        kind: 'chat',
        ai_provider: 'gemini',
        lease_token: crypto.randomUUID(),
        tenant_id: crypto.randomUUID(),
        actor_id: crypto.randomUUID(),
        input: {
          providerConsent: aiService(env).consentId,
          message,
          skill: 'tor-government-writing',
          documentTool,
          useMemory: false,
        },
      });
    if (target.pathname.endsWith('/rpc/worker_payload'))
      return Response.json({
        run: { reserved_cents: 7, input_rate: 75, output_rate: 375 },
        session: { visibility: 'private', draft: '' },
        sources: [
          { source_key: '__authority', title: '', body: authority, source_version: '', provenance: {} },
          { source_key: '__organization', title: '', body: '', source_version: '', provenance: {} },
          ...sources,
        ],
        skills: jobSkills,
        memories: [],
        documents: [],
        history: [{ role: 'user', body: message }],
      });
    if (target.pathname.endsWith('/member_profiles')) return Response.json([]);
    if (target.pathname.endsWith(':countTokens')) return Response.json({ totalTokens: 1200 });
    if (target.pathname.endsWith(':generateContent')) {
      generation = JSON.parse(String(init?.body));
      return Response.json({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: draft }] } }],
        usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 300 },
      });
    }
    if (target.pathname.endsWith('/rpc/finish_run')) {
      finished.push(JSON.parse(String(init?.body)));
      return Response.json(true);
    }
    return Response.json(true);
  }) as typeof fetch;
  await processOne(env, fetcher);
  return { generation, finished, prompt: String(generation?.contents?.[0]?.parts?.[0]?.text || '') };
}

test('a TOR request with a Skill reaches the model with its contract instead of the missing-source reply', async () => {
  const { generation, finished } = await runTor(registered, skills);
  assert.ok(generation, 'the model was called rather than the missing-source reply');
  const system = generation.systemInstruction.parts[0].text;
  assert.match(system, /<document_tool_contract>/);
  assert.equal(generation.generationConfig.maxOutputTokens, 8192);
  assert.match(generation.contents[0].parts[0].text, /synthetic sixteen sections/);
  assert.equal(finished[0].error, null);
  assert.equal(finished[0].answer.text, draft);
});

// Synthetic Thai text sized like the production TOR files (characters), so the real budgets are exercised.
const thaiText = (chars: number, seed: string) => {
  const words = [
    'ข้อกำหนด',
    'การจัดซื้อ',
    'ครุภัณฑ์',
    'คุณลักษณะ',
    'ผู้เสนอราคา',
    'ตรวจรับ',
    'ระยะเวลา',
    'งบประมาณ',
  ];
  let text = `[${seed}] `;
  for (let i = 0; text.length < chars; i++)
    text += words[(i * 7 + seed.length) % words.length] + (i % 9 ? ' ' : '\n');
  return text.slice(0, chars);
};
const file = (path: string, chars: number, extra = ''): RegisteredSource => ({
  source_key: 'support-' + path.replace(/\W+/g, '-'),
  title: path.split('/').slice(-2).join('/'),
  body: extra || thaiText(chars, path),
  source_version: 'synthetic',
  provenance: { kind: 'skill-support', path },
});
const COMMON = 'skills/common/thai-official-documents';
const PM = 'skills/pm/tor-government-writing';
const link = (to: string) => `ใช้แหล่งกลางเดียว [กลาง](../../../${to})`;
const keyOf = (all: RegisteredSource[], path: string) =>
  all.find((s) => s.provenance.path === path)!.source_key;
const productionSized = () => {
  const registered = [
    file(`${PM}/references/tor-drafting-guide.md`, 5357),
    file(`${PM}/references/procurement-source-map.md`, 2942),
    file(`${PM}/examples/task-adaptations.md`, 3117),
    file(
      `${PM}/templates/tor-16-sections-template.md`,
      0,
      link('common/thai-official-documents/templates/tor-16-sections-template.md'),
    ),
    file(
      `${PM}/examples/tor-goods-ai-computer-master-example.md`,
      0,
      link('common/thai-official-documents/examples/tor-goods-ai-computer-master-example.md'),
    ),
    file(`${COMMON}/templates/tor-16-sections-template.md`, 5523),
    file(
      `${COMMON}/examples/tor-goods-ai-computer-master-example.md`,
      0,
      ('ครุภัณฑ์คอมพิวเตอร์ปัญญาประดิษฐ์ AI Computer ' + thaiText(14811, 'master-example')).slice(0, 14790) +
        ' [ท้ายตัวอย่าง]',
    ),
    file(`${COMMON}/references/drafting-checks.md`, 3806),
    file(`${COMMON}/references/thai-layout.md`, 2955),
  ];
  const instructions = (chars: number, seed: string) => thaiText(chars, seed);
  const jobSkills = [
    {
      ...skill('tor-government-writing'),
      instructions: instructions(7375, 'tor-skill'),
      metadata: {
        support_source_keys: registered
          .filter((s) => String(s.provenance.path).startsWith(PM))
          .map((s) => s.source_key),
        required_source_keys: [],
      },
    },
    { ...skill('thai-official-documents'), instructions: instructions(11141, 'official-skill') },
  ];
  return { registered, jobSkills };
};

test('a production-sized TOR fits the budget and reads every working file exactly once', async () => {
  const { registered, jobSkills } = productionSized();
  const { generation, finished, prompt } = await runTor(registered, jobSkills);
  assert.equal(finished[0].error, null, 'the run must not stop with CONTEXT_LIMIT');
  assert.ok(generation);
  assert.ok(estimateTextTokens(prompt).estimatedTokens <= 40000);
  // Both Skills' instructions, the 16-section template, the checks and the guides are all read, each once.
  assert.match(prompt, /\[tor-skill\]/);
  assert.match(prompt, /\[official-skill\]/);
  for (const path of [
    `${COMMON}/templates/tor-16-sections-template.md`,
    `${COMMON}/references/drafting-checks.md`,
    `${COMMON}/references/thai-layout.md`,
    `${PM}/references/tor-drafting-guide.md`,
    `${PM}/references/procurement-source-map.md`,
    `${PM}/examples/task-adaptations.md`,
  ])
    assert.equal(prompt.split(`<reference name="${keyOf(registered, path)}">`).length - 1, 1, path);
  assert.doesNotMatch(prompt, /ข้ามเพราะบริบทเต็ม/);
});

test('when working files do not fit, the template stays and every skipped file is named', () => {
  const { registered, jobSkills } = productionSized();
  const { parts, sources } = documentContext('tor', jobSkills, registered, { budgetTokens: 9000 });
  const text = parts.join('\n');
  // The supporting Skill (about 7,700 estimated tokens) and the template are required; references are not.
  assert.match(text, /\[official-skill\]/);
  assert.ok(sources.some((s) => s.title.endsWith('tor-16-sections-template.md')));
  assert.ok(!sources.some((s) => s.title.endsWith('drafting-checks.md')));
  const skipped = text.match(/ข้ามเพราะบริบทเต็ม: ([^\n]+)/)?.[1] || '';
  for (const path of [`${COMMON}/references/drafting-checks.md`, `${PM}/references/tor-drafting-guide.md`])
    assert.ok(skipped.includes(path), path);
});

test('files the chosen Skill already loaded are not loaded again', () => {
  const { registered, jobSkills } = productionSized();
  const guide = registered.find((s) => s.source_key.endsWith('tor-drafting-guide-md'))!;
  const { parts } = documentContext('tor', jobSkills, registered, { loaded: [guide.source_key] });
  assert.ok(!parts.join('\n').includes(`${PM}/references/tor-drafting-guide.md ·`));
});

test('a TOR for an AI computer reads the matching worked example in full, as Desktop does', async () => {
  const { registered, jobSkills } = productionSized();
  const { finished, prompt } = await runTor(
    registered,
    jobSkills,
    'ร่าง TOR (ซื้อพัสดุ / ครุภัณฑ์) คอมพิวเตอร์สำหรับประมวลผลงาน AI ประสิทธิภาพสูง',
  );
  assert.equal(finished[0].error, null);
  const example = keyOf(registered, `${COMMON}/examples/tor-goods-ai-computer-master-example.md`);
  assert.equal(prompt.split(`<reference name="${example}">`).length - 1, 1);
  // The whole example, not the first 6,000 characters.
  assert.match(prompt, /\[ท้ายตัวอย่าง\]/);
  assert.ok(estimateTextTokens(prompt).estimatedTokens <= 48000);
});

test('outside drafting, support files stay cut at 6,000 characters', () => {
  const { registered, jobSkills } = productionSized();
  const { parts } = skillContext(jobSkills[0], registered, 'คอมพิวเตอร์ AI Computer');
  assert.doesNotMatch(parts.join('\n'), /\[ท้ายตัวอย่าง\]/);
  assert.match(parts.join('\n'), /\[แสดงข้อความบางส่วน\]/);
});

test('drafting tools load the TOR content guide and the official-letter writing guide', () => {
  assert.ok(documentTool('tor')!.references.includes(`${PM}/references/tor-content-by-type.md`));
  for (const id of ['memo', 'letter'])
    assert.ok(documentTool(id)!.references.includes(`${COMMON}/references/saraban-writing-guide.md`), id);
});

test('a drafting guide keeps its final sections through either context path, once in the worker', async () => {
  const { registered, jobSkills } = productionSized();
  const guide = file(
    `${PM}/references/tor-content-by-type.md`,
    0,
    thaiText(10684, 'type-guide') + ' [ท้ายคู่มือคุณสมบัติและค่าปรับ]',
  );
  registered.push(guide);
  (jobSkills[0].metadata.support_source_keys as string[]).push(guide.source_key);
  const query = `ร่าง TOR ${guide.provenance.path}`;
  const selected = skillContext(jobSkills[0], registered, query, { fullExamples: true, maxTokens: 45000 });
  assert.match(selected.parts.join('\n'), /\[ท้ายคู่มือคุณสมบัติและค่าปรับ\]/);
  const direct = documentContext('tor', jobSkills, registered);
  assert.match(direct.parts.join('\n'), /\[ท้ายคู่มือคุณสมบัติและค่าปรับ\]/);
  const { finished, prompt } = await runTor(registered, jobSkills, query);
  assert.equal(finished[0].error, null);
  assert.match(prompt, /\[ท้ายคู่มือคุณสมบัติและค่าปรับ\]/);
  assert.equal(prompt.split(`<reference name="${guide.source_key}">`).length - 1, 1);
  assert.ok(estimateTextTokens(prompt).estimatedTokens <= 48000);
});

test('memo and letter keep the end of the 14k writing guide and expose missing imports', () => {
  const guide = file(
    `${COMMON}/references/saraban-writing-guide.md`,
    0,
    thaiText(13908, 'saraban-guide') + ' [ท้ายคู่มือหน้าต่อและตรวจก่อนส่ง]',
  );
  for (const id of ['memo', 'letter'] as const) {
    const { parts, sources } = documentContext(id, skills, [guide]);
    assert.match(parts.join('\n'), /\[ท้ายคู่มือหน้าต่อและตรวจก่อนส่ง\]/);
    assert.equal(sources.filter((s) => s.id === guide.source_key).length, 1);
    const missing = documentContext(id, skills, []);
    assert.match(missing.parts.join('\n'), /ยังไม่มีในระบบ: .*saraban-writing-guide\.md/);
  }
});

test('a bounded TOR context reads type-specific content before optional general references', () => {
  const { registered, jobSkills } = productionSized();
  const guide = file(
    `${PM}/references/tor-content-by-type.md`,
    0,
    thaiText(10684, 'type-guide') + ' [ท้ายคู่มือคุณสมบัติและค่าปรับ]',
  );
  const mandatory = documentContext('tor', jobSkills, registered, { budgetTokens: 0 });
  const budgetTokens =
    estimateTextTokens(mandatory.parts.join('\n')).estimatedTokens +
    estimateTextTokens(guide.body).estimatedTokens +
    1000;
  const { parts, sources } = documentContext('tor', jobSkills, [...registered, guide], { budgetTokens });
  const text = parts.join('\n');
  assert.match(text, /\[ท้ายคู่มือคุณสมบัติและค่าปรับ\]/);
  assert.ok(
    sources.some((s) => s.id === central.source_key || s.title.endsWith('tor-16-sections-template.md')),
  );
  assert.match(text, /ข้ามเพราะบริบทเต็ม: .*tor-drafting-guide\.md/);
});

test('oversized drafting references remain bounded and explicitly marked as partial', () => {
  const guide = file(`${PM}/references/tor-drafting-guide.md`, 0, 'x'.repeat(16000) + ' [นอกขอบเขตไฟล์]');
  const selected = skill('tor-government-writing', [guide.source_key]);
  for (const context of [
    skillContext(selected, [guide], String(guide.provenance.path), { fullExamples: true }),
    documentContext('tor', skills, [guide]),
  ]) {
    assert.doesNotMatch(context.parts.join('\n'), /\[นอกขอบเขตไฟล์\]/);
    assert.match(context.parts.join('\n'), /\[แสดงข้อความบางส่วน\]/);
  }
});

const signing =
  'authorities:\n  official-signing:\n    name: "ลงนาม"\n    authorizedRole: authorized-signatory\n    humanInTheLoop: mandatory\n    triggers: [ลงนามสัญญา, ลงนามแทน]';

test('a form fact such as the contract-signing date does not stop a document draft, as in Desktop', async () => {
  const message = 'ร่าง TOR (จ้างงาน / บริการ) ระยะเวลา: 60 วันนับจากลงนามสัญญา';
  const { generation, finished } = await runTor(registered, skills, message, { authority: signing });
  assert.ok(generation, 'the model drafted instead of the authority reply');
  assert.equal(finished[0].answer.text, draft);
});

test('a chat question that mentions signing is answered, and the rules still forbid acting for an authority', async () => {
  const { generation, finished } = await runTor(registered, skills, 'ขั้นตอนลงนามสัญญาจ้างมีอะไรบ้าง', {
    authority: signing,
    documentTool: null,
  });
  assert.ok(generation, 'the model answered instead of the authority reply');
  assert.equal(finished[0].error, null);
  assert.match(generation.systemInstruction.parts[0].text, /อนุมัติแทนผู้มีอำนาจ/);
});

test('after a draft, questions and /skill commands are chat while other turns revise the document', () => {
  assert.equal(turnDocumentTool('tor', 'ร่าง TOR (จ้างงาน / บริการ) จากข้อมูลในฟอร์ม', false), 'tor');
  assert.equal(turnDocumentTool('tor', 'เพิ่มหัวข้อค่าปรับ', true), 'tor');
  assert.equal(turnDocumentTool('tor', 'ส่วนขอบเขตงานยังสั้นไป ขยายรายละเอียดบูธ', true), 'tor');
  assert.equal(turnDocumentTool('tor', '/step:receipt-audit ตรวจใบเสร็จค่าอาหารว่าง 35 คน', true), undefined);
  assert.equal(turnDocumentTool('tor', 'ลาพักร้อนสะสมได้กี่วัน', true), undefined);
  assert.equal(turnDocumentTool('tor', 'ทำไมต้องมีเกณฑ์ตรวจรับ', true), undefined);
  assert.equal(turnDocumentTool(undefined, 'เพิ่มหัวข้อค่าปรับ', true), undefined);
  // A check asks for findings, not a new draft (the draft hint's button sends this).
  assert.equal(
    turnDocumentTool(
      'memo',
      'ช่วยตรวจร่างเอกสารที่เปิดอยู่และสรุปรายการจุดที่ยังเว้นว่างหรือรอเติมข้อมูลทั้งหมดเป็นข้อสั้น ๆ',
      true,
    ),
    undefined,
  );
  assert.equal(turnDocumentTool('memo', 'ตรวจคำผิดแล้วแก้ให้ด้วย', true), 'memo');
});
