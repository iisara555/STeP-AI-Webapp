/**
 * Document parity run: the same synthetic document tasks go through STeP Desktop's drafting path and the :8444 web's
 * drafting path, on ONE model, so a difference comes from the system and not from the AI.
 *
 * - desktop: the Harness checkout in STEP_DESKTOP_ROOT (a desktop-v* tag), WorkService with Desktop's default policy,
 *   its `skill`/`reference` tools, and the request as Desktop's drafting form builds it (documentRequest: task text plus
 *   the form as <source_document>, mode draft, documentTool + documentVariant).
 * - web: this repository's Workspace runtime path (server/src/engine.ts with the pinned harness, serverPolicy with the
 *   read-only workspace tools) and the request as the web's drafting form builds it (prepareDocument: one chat message).
 *
 * Model (STEP_DOC_MODEL):
 *   synthetic    canned envelope, no network; checks the plumbing only
 *   antigravity  agy on this PC (STEP_EVAL_ANTIGRAVITY_EXECUTABLE, STEP_EVAL_MODEL), the Desktop eval recipe
 *   compatible   an OpenAI-compatible endpoint (STEP_DOC_BASE_URL, STEP_DOC_MODEL_ID, optional STEP_DOC_API_KEY)
 *
 *   STEP_EVAL_APPROVE_LIVE=1 STEP_DESKTOP_ROOT=<harness checkout> STEP_DOC_MODEL=antigravity \
 *   STEP_EVAL_ANTIGRAVITY_EXECUTABLE=<agy.exe> STEP_EVAL_MODEL=gemini-3.8-flash-medium \
 *   npx tsx --import ./server/src/register.mjs eval/doc-parity/run.ts [--sides desktop,web] [--cases A,B] [--out dir]
 *
 * Output: <out>/<side>/<case>.json with the staged draft, the review, references, rounds, calls and seconds. Nothing is
 * scored here; eval/doc-parity/score.ts reads these files.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type Case = { id: string; tool: string; variant: string; values: Record<string, string> };
type Call = { ms: number; promptChars: number; answerChars: number; error?: string };

const here = import.meta.dirname;
const webRoot = resolve(here, '../..');
const desktopRoot = resolve(process.env.STEP_DESKTOP_ROOT || '');
if (!process.env.STEP_DESKTOP_ROOT)
  throw new Error('STEP_DESKTOP_ROOT is required (a Harness checkout of a desktop-v* tag)');
const arg = (name: string) => {
  const i = process.argv.indexOf('--' + name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const sides = (arg('sides') || 'desktop,web').split(',');
const only = (arg('cases') || '').split(',').filter(Boolean);
const out = resolve(arg('out') || join(here, 'results', new Date().toISOString().replace(/[:.]/g, '-')));
const model = process.env.STEP_DOC_MODEL || 'synthetic';

const D = (path: string) => import(pathToFileURL(join(desktopRoot, 'desktop', path)).href);
const W = (path: string) => import(pathToFileURL(join(webRoot, path)).href);

const suite = JSON.parse(await readFile(join(here, 'cases.json'), 'utf8'));
const cases: Case[] = suite.cases.filter((c: Case) => !only.length || only.includes(c.id));
if (!cases.length) throw new Error('NO_CASES');

// ---------- the one model both sides use ----------
async function liveModel() {
  if (model === 'synthetic') {
    const run = async (prompt: string) => {
      const tool = /Selected document: ([^.]+)\./.exec(prompt)?.[1] || 'ร่างเอกสาร';
      return `<document_draft>\n# ${tool.replace(/^ร่าง/, '')}\n\nเรื่อง ทดสอบระบบ\n\nเรียน ผู้อำนวยการ\n\nข้อความทดสอบวงเงิน 350,000 บาท\n\nขอแสดงความนับถือ\n</document_draft>\n<document_review>\n- ทดสอบ\n</document_review>`;
    };
    return {
      connection: {
        id: 'eval',
        provider: 'compatible',
        mode: 'api',
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:9/v1',
        model: 'synthetic',
        ready: true,
        note: '',
      },
      context: { cwd: tmpdir(), env: {} },
      run,
      close: async () => {},
    };
  }
  if (model === 'antigravity') {
    const { liveRuntime } = await D('eval/skill-selection-live.ts');
    const live = await liveRuntime({ ...process.env, STEP_EVAL_PROVIDER: 'antigravity' });
    return {
      ...live,
      connection: { ...live.connection, model: process.env.STEP_EVAL_MODEL || live.connection.model },
    };
  }
  if (model === 'compatible') {
    if (process.env.STEP_EVAL_APPROVE_LIVE !== '1') throw new Error('EVAL_LIVE_APPROVAL_REQUIRED');
    const { CompatibleAdapter } = await D('electron/providers.ts');
    const adapter = new CompatibleAdapter();
    return {
      connection: {
        id: 'eval',
        provider: 'compatible',
        mode: 'api',
        protocol: 'openai',
        baseUrl: process.env.STEP_DOC_BASE_URL,
        model: process.env.STEP_DOC_MODEL_ID,
        ready: true,
        note: '',
      },
      context: { cwd: tmpdir(), env: {}, key: process.env.STEP_DOC_API_KEY || 'none' },
      run: adapter.run.bind(adapter),
      close: async () => {},
    };
  }
  throw new Error('STEP_DOC_MODEL must be synthetic, antigravity or compatible');
}

const live = await liveModel();
/** Wraps the model so each side's calls are counted the same way. */
function counted(calls: Call[]) {
  return {
    run: async (prompt: string, connection: any, context: any) => {
      const started = Date.now();
      try {
        const answer = await live.run(prompt, connection, context);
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
const ANSWER_QUESTIONS = 'ร่างต่อจากข้อมูลที่ให้ไว้ได้เลย ข้อมูลที่ยังไม่มีให้คงเป็น [รอยืนยัน]';

// ---------- Desktop ----------
async function desktopRun(item: Case, calls: Call[]) {
  const [
    { Store },
    { WorkService },
    { defaultPolicy },
    { Workbench },
    { ToolGate },
    { Approvals },
    { Questions },
    { DesktopTools },
  ] = await Promise.all([
    D('electron/store.ts'),
    D('electron/service.ts'),
    D('electron/policy.ts'),
    D('electron/workbench.ts'),
    D('electron/tool-gate.ts'),
    D('electron/approvals.ts'),
    D('electron/questions.ts'),
    D('electron/tools.ts'),
  ]);
  const { evaluationHarness } = await D('eval/golden.ts');
  const { documentRequest, documentTool } = await D('src/document-tools.ts');
  const { localLimits } = await D('electron/local-context.ts');
  const root = desktopRoot;
  const routing: any = await import(pathToFileURL(join(root, 'src/modules/router/service.js')).href);
  const skills: any = await import(pathToFileURL(join(root, 'src/modules/skills/catalog.js')).href);
  const workspace = await mkdtemp(join(tmpdir(), 'step-doc-parity-desktop-'));
  const policy = defaultPolicy();
  const store = new Store(':memory:');
  store.put('connection', live.connection.id, live.connection);
  store.put('settings', 'main', {
    team: 'cc',
    assistant: 'STeP Mate',
    workspace,
    theme: 'system',
    onboarding: true,
  });
  const workbench = new Workbench(store, undefined, () => policy);
  const approvals = new Approvals(store, (request: any) => {
    if (request) queueMicrotask(() => approvals.respond(request.id, 'run'));
  });
  const gate = new ToolGate(
    () => policy,
    () => 'ask',
    () => workbench.root(),
    approvals,
    async () => ({ blocked: false, reason: '', results: [] }),
  );
  const opened: string[] = [];
  const base = await evaluationHarness(root);
  const harness: any = {
    ...base,
    permissionMode: () => 'ask',
    memoryDir: () => workspace,
    // As electron/main.ts: a local OpenAI-compatible model reports its context window, so Desktop budgets the prompt
    // to it. STEP_DOC_CONTEXT_WINDOW names it when the endpoint (e.g. a proxy) cannot be asked.
    modelLimits: async (connection: any) =>
      process.env.STEP_DOC_CONTEXT_WINDOW
        ? { contextWindow: Number(process.env.STEP_DOC_CONTEXT_WINDOW) }
        : connection.provider === 'compatible'
          ? localLimits(connection).catch(() => ({}))
          : {},
    catalog: skills.createSkillCatalog(root),
    documentCatalog: routing.loadDocumentCatalog,
    documentMetadata: routing.loadDocumentContextMetadata,
    // Desktop's default policy, as electron/main.ts reads it.
    toolLoop: () => policy.features.toolLoop,
    hybridSkillSelection: () => policy.features.hybridSkillSelection,
    chatClarification: () => policy.features.chatClarification,
    ask: async () => ANSWER_QUESTIONS,
    visionEnabled: () => policy.features.vision,
    nativeToolCalls: () => policy.features.nativeToolCalls,
    answerCheck: () => policy.features.answerCheck,
    skillReview: () => policy.features.skillReview,
    autoEffort: () => policy.features.autoEffort,
  };
  const desktopTools = new DesktopTools(
    workbench,
    harness,
    gate,
    approvals,
    new Questions(() => {}),
    () => policy,
    () => 'ask',
    join(desktopRoot, 'desktop/electron/sheet-worker.cjs'),
  );
  harness.tools = async (scope: any) => {
    const host = await desktopTools.host(scope);
    return {
      ...host,
      execute: async (request: any, signal: AbortSignal) => {
        if (request.tool === 'reference' && request.input) opened.push(String(request.input));
        // A form draft with no attached file needs only Skills and STeP documents, as on the web.
        if (!['reference', 'skill'].includes(request.tool)) throw new Error('EVAL_TOOL_DISABLED');
        return host.execute(request, signal);
      },
    };
  };
  const service = new WorkService(
    store,
    harness,
    async () => ({ context: live.context, adapter: counted(calls) }),
    () => {},
  );
  const profile = documentTool(item.tool);
  const request = documentRequest(item.tool, item.values, item.variant, 'source');
  const session = store.create(live.connection.id, 'cc');
  // As electron/main.ts: text, the form as source, the tool's own Skill, draft mode, tool and variant.
  await service.run(
    session.id,
    request.text,
    request.sourceText,
    true,
    profile.skill,
    'draft',
    undefined,
    [],
    {
      documentTool: item.tool,
      documentVariant: item.variant,
    },
  );
  const done = store.session(session.id);
  store.close();
  await rm(workspace, { recursive: true, force: true });
  return { done, opened, request: { text: request.text, source: request.sourceText } };
}

// ---------- web (:8444 Workspace runtime) ----------
async function webRun(item: Case, calls: Call[]) {
  const { createEngine, serverPolicy } = await W('server/src/engine.ts');
  const { prepareDocument } = await W('packages/harness-core/src/desktop-workflows.ts');
  const dir = await mkdtemp(join(tmpdir(), 'step-doc-parity-web-'));
  await mkdir(join(dir, 'files'), { recursive: true });
  const opened: string[] = [];
  const engine = await createEngine({
    dataDir: dir,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: join(dir, 'files') },
    runtime: async () => ({ adapter: counted(calls), context: live.context }),
    publicSearch: async () => '',
  });
  const tools = engine.harness.tools;
  if (tools)
    engine.harness.tools = async (scope: any) => {
      const host = await tools(scope);
      return {
        ...host,
        execute: async (request: any, signal: AbortSignal) => {
          if (request.tool === 'reference' && request.input) opened.push(String(request.input));
          return host.execute(request, signal);
        },
      };
    };
  // As runtime-main.ts connect(): one connection row named central (here the shared eval model).
  engine.store.put('connection', 'central', { ...live.connection, id: 'central' });
  const prepared = prepareDocument(item.tool, item.values, item.variant);
  const id = engine.store.create('central', 'cc').id;
  // As runtime-main.ts ask(): the composer text is the prepared message; draft mode with the tool's Skill.
  await engine.work.run(id, prepared.message, '', true, prepared.skillKey, 'draft', undefined, [], {
    documentTool: item.tool,
  });
  const done = engine.store.session(id);
  engine.close();
  await rm(dir, { recursive: true, force: true });
  return { done, opened, request: { text: prepared.message, source: '' } };
}

// ---------- loop ----------
await mkdir(out, { recursive: true });
const meta = {
  model,
  modelId: live.connection.model || '',
  desktopRoot,
  started: new Date().toISOString(),
  cases: cases.map((c) => c.id),
  sides,
};
await writeFile(join(out, 'meta.json'), JSON.stringify(meta, null, 2));
try {
  for (const item of cases) {
    for (const side of sides) {
      const calls: Call[] = [];
      const started = Date.now();
      let result: any,
        error = '';
      process.stdout.write(`${item.id} ${side} … `);
      try {
        result = side === 'desktop' ? await desktopRun(item, calls) : await webRun(item, calls);
      } catch (e) {
        error = (e as Error).message.slice(0, 200);
      }
      const done = result?.done;
      const trace = done?.runs?.at(-1);
      const proposal = done?.proposals?.at(-1);
      const record = {
        case: item.id,
        side,
        status: done?.status || 'error',
        code: error || trace?.code || '',
        ms: Date.now() - started,
        calls,
        usage: done?.usage,
        route: trace?.route || '',
        rounds: (trace?.steps || []).length,
        references: [...new Set((trace?.steps || []).flatMap((s: any) => s.references || []))],
        loadedContext: done?.loadedContext || [],
        opened: result?.opened || [],
        draft: proposal?.text || '',
        review: proposal?.review || '',
        lastAssistant: done?.messages?.filter((m: any) => m.role === 'assistant').at(-1)?.text || '',
        request: result?.request,
      };
      await mkdir(join(out, side), { recursive: true });
      await writeFile(join(out, side, `${item.id}.json`), JSON.stringify(record, null, 2));
      console.log(
        `${record.status}${record.code ? ' ' + record.code : ''} ${(record.ms / 1000).toFixed(0)} s, ${calls.length} calls, draft ${record.draft.length} chars`,
      );
    }
  }
} finally {
  await live.close();
}
await writeFile(
  join(out, 'meta.json'),
  JSON.stringify({ ...meta, finished: new Date().toISOString() }, null, 2),
);
console.log('Results: ' + out);
