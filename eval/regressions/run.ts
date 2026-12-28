/**
 * Regression run: every case in cases.json is a failure the AI really made, rewritten with synthetic data. Each case
 * runs as a fresh chat through the :10000 Workspace runtime path (server/src/engine.ts with the pinned harness, the
 * Workspace tools, the native tool loop, the empty-answer retry and the tool-call repair of runtime-main.ts), so a
 * change to the engine, a Skill or organization knowledge can be checked for old failures coming back.
 *
 * The web is synthetic too: the search front and web_fetch answer only from each case's `web` fixture, so a run never
 * uses the organization's search engines (they suspend the machine after ~25 searches) and gives the same evidence
 * every time. Files come from the case's `files`. Nothing is sent anywhere but the model endpoint.
 *
 * Model: an OpenAI-compatible endpoint such as the org AI gateway on ik-node-01, with the test budget account
 * (eval@step.invalid) so staff budget is not charged.
 *   STEP_EVAL_APPROVE_LIVE=1 STEP_EVAL_BASE_URL=http://127.0.0.1:8788/v1 STEP_EVAL_MODEL_ID=step-chat \
 *   STEP_EVAL_API_KEY=<token> npx tsx --import ./server/src/register.mjs eval/regressions/run.ts \
 *   [--cases a,b] [--open] [--out dir] [--gap-ms 3000]
 * Without STEP_EVAL_APPROVE_LIVE a canned model checks the plumbing only (no network). STEP_EVAL_NATIVE_LOOP=0 runs
 * without the native tool loop (as Desktop does). Open cases (still failing on main) run only with --open.
 *
 * Output: <out>/<case>.json (report.ts grades them) and meta.json.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createEngine, serverPolicy } from '../../server/src/engine.ts';
import { normalizingToolAdapter } from '../../server/src/tool-format.ts';
import { emptyAnswerRetryAdapter } from '../../server/src/empty-answer-retry.ts';
import {
  searchingAdapter,
  webEvidence,
  type WebEvidenceOptions,
} from '../../server/src/web-search/evidence.ts';
import { aboutTheAi, aiStatusBlock } from '../../server/src/workspace/ai-status.ts';
import { CompatibleAdapter } from '../../harness/desktop/electron/providers.ts';
import { selectedCases, type RegressionCase, type RunRecord } from './grade.ts';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const here = import.meta.dirname;
const only = process.argv.includes('--cases') ? (arg('cases') ?? '') : undefined;
const withOpen = process.argv.includes('--open');
const gapMs = Number(arg('gap-ms') || 3000);
const out = resolve(arg('out') || join(here, 'results', new Date().toISOString().replace(/[:.]/g, '-')));
const suite = JSON.parse(await readFile(join(here, 'cases.json'), 'utf8'));
const cases = selectedCases(suite.cases, only, withOpen);
if (!cases.length) throw new Error('NO_CASES');
const live = process.env.STEP_EVAL_APPROVE_LIVE === '1';
if (live && !(process.env.STEP_EVAL_BASE_URL && process.env.STEP_EVAL_MODEL_ID))
  throw new Error('STEP_EVAL_BASE_URL_REQUIRED');
const model = live ? process.env.STEP_EVAL_MODEL_ID! : 'synthetic';
const nativeLoop = process.env.STEP_EVAL_NATIVE_LOOP !== '0';

/** A synthetic AI status, as the Gateway gives the chat when someone asks about the AI itself (ai-status.ts). */
const STATUS = {
  model: {
    id: 'step-chat',
    label: 'step-chat',
    name: 'DeepSeek V4.1 Flash 1214',
    upstream: 'deepseek/deepseek-v4.1-flash-1214',
  },
  pictures: null,
  fallback: null,
  thinking: { levels: ['low', 'medium', 'high'] },
  usage: { month: '2026-12', spentUsd: 2.6, capUsd: 3.1, requests: 2691, spentThb: 84, thbPerUsd: 32 },
};
/** An 8×8 white JPEG: a picture the files tool must treat as a picture. */
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD0CiiigD//2Q==',
  'base64',
);

const connection = {
  id: 'central',
  provider: 'compatible',
  mode: 'api',
  protocol: 'openai',
  baseUrl: live ? process.env.STEP_EVAL_BASE_URL : 'http://127.0.0.1:9/v1',
  model,
  contextWindow: 128000,
  maxOutputTokens: 32000,
  ready: true,
  note: '',
  models: [
    { id: model, label: model, nativeToolCalls: true, ...(nativeLoop ? { nativeToolLoop: true } : {}) },
  ],
};
const canned = { run: async (prompt: string) => `คำตอบจำลอง ${prompt.length}` };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The search front and page reader of one case, answering only from its fixture. */
function syntheticWeb(item: RegressionCase, queries: string[]) {
  const pages = item.web?.pages || {};
  const fetchJson: NonNullable<WebEvidenceOptions['fetchJson']> = async (url) => {
    const query = new URL(url).searchParams.get('q') || '';
    queries.push(query);
    return { query, results: item.web?.results || [], cached: false, at: new Date().toISOString() };
  };
  const fetchPage = async (
    url: string,
    _signal?: AbortSignal,
    _proxy?: string,
    _resolve?: unknown,
    format?: string,
  ) => {
    const html = pages[url];
    if (html === undefined) throw new Error('WEB_FETCH_FAILED');
    return {
      url,
      text:
        format === 'html'
          ? html
          : html
              .replace(/<[^>]+>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim(),
    };
  };
  const options: WebEvidenceOptions = { url: 'http://127.0.0.1:9', fetchJson, fetchPage };
  return { options, fetchPage };
}

async function runCase(item: RegressionCase): Promise<RunRecord> {
  const dir = await mkdtemp(join(tmpdir(), 'step-regression-'));
  const filesDir = join(dir, 'files');
  await mkdir(filesDir, { recursive: true });
  for (const file of item.files || [])
    await writeFile(join(filesDir, file.name), file.jpeg ? JPEG : file.text || '');
  const queries: string[] = [];
  const web = syntheticWeb(item, queries);
  const engine = await createEngine({
    dataDir: dir,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: {
      filesDir,
      allowWeb: () => true,
      fetchPage: web.fetchPage as never,
    },
    // No one answers a question card in a regression run, as an employee who has left the chat.
    ask: async () => undefined as never,
    publicSearch: (query: string, signal: AbortSignal) => webEvidence(query, signal, web.options),
    runtime: async () => ({
      adapter: live
        ? emptyAnswerRetryAdapter(
            normalizingToolAdapter(searchingAdapter(new CompatibleAdapter(), web.options)),
          )
        : canned,
      context: { cwd: filesDir, env: {}, key: process.env.STEP_EVAL_API_KEY || 'none' },
    }),
  });
  try {
    engine.store.put('connection', 'central', connection);
    if (item.aiStatus)
      engine.harness.extraContext = async (_id: string, query: string) =>
        aboutTheAi(query)
          ? { text: aiStatusBlock({ gateway: STATUS, effort: 'high' } as never), loaded: [] }
          : (undefined as never);
    const id = engine.store.create('central', 'cc').id;
    const privacy = [...(item.turns || []), item.message].map((text) => {
      const scan = engine.work.review(text, '');
      return { action: scan.action, masked: scan.masked, labels: scan.labels };
    });
    for (const turn of item.turns || []) await engine.work.run(id, turn, '', true, undefined, 'chat');
    queries.length = 0;
    const previousMessages = engine.store.session(id).messages.length;
    const started = Date.now();
    await engine.work.run(id, item.message, '', true, item.skill, 'chat');
    // The STeP answer check may finish after the answer; its flags belong to the result.
    await engine.work.settledChecks?.();
    const done = engine.store.session(id);
    const run = done.runs?.at(-1);
    const assistant = done.messages
      .slice(previousMessages)
      .filter((m: any) => m.role === 'assistant')
      .at(-1);
    return {
      case: item.id,
      status: done.status,
      code: run?.code || '',
      answer: assistant?.text || '',
      tools: (run?.steps || [])
        .flatMap((step: any) => step.tools || [])
        .map((t: any) => ({ tool: t.tool, ok: t.ok, ...(t.code ? { code: t.code } : {}) })),
      searches: [...queries],
      skill: run?.skillSelection?.skill || done.skill || '',
      privacy,
      unsupported: (assistant?.check?.unsupported || []).map((u: any) => String(u.claim || '')),
      seconds: Math.round((Date.now() - started) / 100) / 10,
    };
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
}

await mkdir(out, { recursive: true });
// An interrupted rerun must never be graded against leftover results from a previous run.
const previous = await import('node:fs/promises').then((fs) => fs.readdir(out));
if (previous.some((file) => file.endsWith('.json'))) throw new Error('RESULT_DIRECTORY_NOT_EMPTY');
for (const [i, item] of cases.entries()) {
  if (live && i) await sleep(gapMs);
  process.stdout.write(`${item.id}${item.open ? ' (open)' : ''} … `);
  let record: RunRecord;
  try {
    record = await runCase(item);
  } catch (error) {
    record = { case: item.id, status: 'error', code: (error as Error).message.slice(0, 200), answer: '' };
  }
  await writeFile(join(out, `${item.id}.json`), JSON.stringify(record, null, 2));
  const trail = (record.tools || []).map((t) => t.tool + (t.ok ? '' : '!' + (t.code || ''))).join(' ');
  console.log(
    `${record.status}${record.code ? ' ' + record.code : ''} ${record.seconds ?? '-'} s [${trail}]`,
  );
}
await writeFile(
  join(out, 'meta.json'),
  JSON.stringify(
    {
      live,
      model,
      nativeLoop,
      cases: cases.length,
      caseIds: cases.map((c) => c.id),
      finished: new Date().toISOString(),
    },
    null,
    2,
  ),
);
console.log('Results: ' + out);
