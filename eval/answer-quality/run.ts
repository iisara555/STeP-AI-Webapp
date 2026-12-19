/**
 * Answer-quality run: the requests behind the owner's first-time-staff review (2026-12-19) go through the :10000
 * Workspace runtime path (server/src/engine.ts with the pinned harness and serverPolicy), on the organization's
 * models, so a fix to the engine or its Skills can be scored before and after on the same requests.
 *
 * Model: an OpenAI-compatible endpoint such as the org AI gateway on ik-node-01.
 *   STEP_EVAL_APPROVE_LIVE=1 STEP_EVAL_BASE_URL=http://127.0.0.1:8788/v1 STEP_EVAL_MODEL_ID=step-chat \
 *   STEP_EVAL_DOCUMENT_MODEL_ID=step-long STEP_EVAL_API_KEY=<token> \
 *   npx tsx --import ./server/src/register.mjs eval/answer-quality/run.ts [--cases a,b] [--out dir]
 * Without STEP_EVAL_APPROVE_LIVE a canned model checks the plumbing only (no network).
 *
 * Output: <out>/<case>.json with the answer, seconds and calls. score.ts grades them.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createEngine, serverPolicy } from '../../server/src/engine.ts';
import { prepareDocument } from '../../packages/harness-core/src/desktop-workflows.ts';
import { CompatibleAdapter } from '../../harness/desktop/electron/providers.ts';

type Case = {
  id: string;
  kind: 'chat' | 'draft-then-check';
  message: string;
  skill?: string;
  tool?: string;
  variant?: string;
  values?: Record<string, string>;
};
type Call = { ms: number; promptChars: number; answerChars: number; error?: string };

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const here = import.meta.dirname;
const only = (arg('cases') || '').split(',').filter(Boolean);
const out = resolve(arg('out') || join(here, 'results', new Date().toISOString().replace(/[:.]/g, '-')));
const suite = JSON.parse(await readFile(join(here, 'cases.json'), 'utf8'));
const cases: Case[] = suite.cases.filter((c: Case) => !only.length || only.includes(c.id));
const live = process.env.STEP_EVAL_APPROVE_LIVE === '1';
if (live && !(process.env.STEP_EVAL_BASE_URL && process.env.STEP_EVAL_MODEL_ID))
  throw new Error('STEP_EVAL_BASE_URL_REQUIRED');

const connection = {
  id: 'central',
  provider: 'compatible',
  mode: 'api',
  protocol: 'openai',
  baseUrl: live ? process.env.STEP_EVAL_BASE_URL : 'http://127.0.0.1:9/v1',
  model: live ? process.env.STEP_EVAL_MODEL_ID : 'synthetic',
  ready: true,
  note: '',
};
const context = { cwd: tmpdir(), env: {}, key: process.env.STEP_EVAL_API_KEY || 'none' };
const adapter = live ? new CompatibleAdapter() : null;
const canned = (prompt: string, ctx: any) =>
  /<document_tool_contract>/.test(String(ctx?.system || ''))
    ? '<document_draft>\n# บันทึกข้อความ\n\nเรื่อง [รอยืนยัน: เรื่อง]\n</document_draft>\n<document_review>\n- ตรวจจำลอง\n</document_review>'
    : `คำตอบจำลอง ${prompt.length}`;

function counted(calls: Call[]) {
  return {
    run: async (prompt: string, conn: any, ctx: any) => {
      const started = Date.now();
      try {
        const answer = adapter ? await adapter.run(prompt, conn, ctx) : canned(prompt, ctx);
        calls.push({
          ms: Date.now() - started,
          promptChars: prompt.length,
          answerChars: String(answer || '').length,
        });
        return answer;
      } catch (error) {
        calls.push({
          ms: Date.now() - started,
          promptChars: prompt.length,
          answerChars: 0,
          error: (error as Error).message.slice(0, 80),
        });
        throw error;
      }
    },
  };
}

async function runCase(item: Case, calls: Call[]) {
  const dir = await mkdtemp(join(tmpdir(), 'step-answer-quality-'));
  await mkdir(join(dir, 'files'), { recursive: true });
  const engine = await createEngine({
    dataDir: dir,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: join(dir, 'files') },
    runtime: async () => ({ adapter: counted(calls), context }),
    publicSearch: async () => '',
  });
  try {
    engine.store.put('connection', 'central', connection);
    const id = engine.store.create('central', 'cc').id;
    let started = Date.now();
    let proposalsBefore = 0;
    if (item.kind === 'draft-then-check') {
      // As runtime-main.ts: a drafting conversation runs on the document model, in draft mode with the tool.
      const documentModel = process.env.STEP_EVAL_DOCUMENT_MODEL_ID;
      if (live && documentModel) {
        const session = engine.store.session(id);
        session.model = documentModel;
        engine.store.put('session', id, session);
      }
      const prepared = prepareDocument(item.tool!, item.values || {}, item.variant);
      await engine.work.run(id, prepared.message, '', true, prepared.skillKey, 'draft', undefined, [], {
        documentTool: item.tool,
      });
      const drafted = engine.store.session(id);
      const proposal = drafted.proposals.at(-1);
      if (proposal) engine.store.accept(id, proposal.id);
      proposalsBefore = engine.store.session(id).proposals.length;
      started = Date.now();
      calls.length = 0;
      // The web keeps a drafting conversation in draft mode; the engine decides question or edit.
      await engine.work.run(id, item.message, '', true, undefined, 'draft');
    } else {
      await engine.work.run(id, item.message, '', true, item.skill, 'chat');
    }
    const done = engine.store.session(id);
    const side = done.sideQuestions?.at(-1)?.answer;
    const assistant = done.messages.filter((m: any) => m.role === 'assistant').at(-1);
    return {
      status: done.status,
      code: done.runs?.at(-1)?.code || '',
      seconds: Math.round((Date.now() - started) / 100) / 10,
      answer: item.kind === 'draft-then-check' ? side || assistant?.text || '' : assistant?.text || '',
      redrafted: item.kind === 'draft-then-check' ? done.proposals.length > proposalsBefore : false,
      draft: item.kind === 'draft-then-check' ? done.draft : undefined,
      model: done.model || connection.model,
    };
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
}

await mkdir(out, { recursive: true });
for (const item of cases) {
  const calls: Call[] = [];
  process.stdout.write(`${item.id} … `);
  let record: any;
  try {
    record = { case: item.id, ...(await runCase(item, calls)), calls };
  } catch (error) {
    record = {
      case: item.id,
      status: 'error',
      code: (error as Error).message.slice(0, 200),
      answer: '',
      calls,
    };
  }
  await writeFile(join(out, `${item.id}.json`), JSON.stringify(record, null, 2));
  console.log(
    `${record.status}${record.code ? ' ' + record.code : ''} ${record.seconds ?? '-'} s, ${record.answer.length} chars`,
  );
}
await writeFile(
  join(out, 'meta.json'),
  JSON.stringify({ live, model: connection.model, finished: new Date().toISOString() }, null, 2),
);
console.log('Results: ' + out);
