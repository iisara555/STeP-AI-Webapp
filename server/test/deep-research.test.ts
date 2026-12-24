import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine, serverPolicy, type Runtime } from '../src/engine.ts';
import {
  gatherResearch,
  jsonObject,
  publicQuery,
  RESEARCH_FILE,
  researchDeps,
  researchEvidence,
  researchRule,
  researchTurn,
  sameUrl,
  type ResearchDeps,
} from '../src/workspace/deep-research.ts';
import { ResearchLimits, researchLimitsFromEnv } from '../src/gateway/research-limits.ts';
import { GatewayError, RunService } from '../src/gateway/runs.ts';
import { webScope } from '../src/web-scope.ts';
import type { SearchResult } from '../src/web-search/service.ts';

// Synthetic search results, pages and AI replies only: nothing here leaves the process.
const result = (
  url: string,
  title: string,
  trusted = false,
  snippet = 'ผลค้นหาสังเคราะห์',
): SearchResult => ({
  url,
  title,
  snippet,
  domain: new URL(url).hostname,
  trusted,
});

const passAll = (text: string) => ({ action: 'pass', redactedText: text });
// An email is the one thing this test's privacy gate stops, as the real one would ask before it leaves.
const noEmails = (text: string) =>
  /@/.test(text) ? { action: 'block-external', redactedText: text } : { action: 'pass', redactedText: text };

function fakeDeps(overrides: Partial<ResearchDeps> = {}) {
  const asked: string[] = [];
  const searched: string[] = [];
  const read: string[] = [];
  const progress: string[] = [];
  const scope = webScope({
    blockedDomains: ['cmu.ac.th'],
    blockedRanges: [],
    allowedHosts: ['www.step.cmu.ac.th'],
  });
  const deps: ResearchDeps = {
    privacy: noEmails,
    progress: (line) => progress.push(line),
    now: () => new Date('2026-12-24T03:00:00Z'),
    sleep: async () => {},
    allowed: (url) => {
      try {
        scope.assertUrl(url);
        return true;
      } catch {
        return false;
      }
    },
    ask: async (prompt) => {
      asked.push(prompt);
      if (prompt.startsWith('You plan'))
        return 'แผน:\n```json\n{"aspects":["แนวทางลดขยะ","ตัวอย่างหน่วยงาน"],"queries":["ลดขยะ งานอบรม","green meeting guideline","ติดต่อ a@b.com"]}\n```';
      return '{"enough": false, "missing": ["ตัวเลขปริมาณขยะ"], "queries": ["ปริมาณขยะ งานประชุม สถิติ", "ลดขยะ งานอบรม"]}';
    },
    search: async (query) => {
      searched.push(query);
      if (query.startsWith('ลดขยะ'))
        return [
          result('https://news.example.com/green#top', 'ข่าวลดขยะ'),
          result('https://www.cmu.ac.th/intranet', 'มช. ภายใน', true),
          result('https://www.pcd.go.th/green', 'กรมควบคุมมลพิษ', true),
        ];
      if (query.startsWith('green'))
        return [
          result('https://news.example.com/green', 'ซ้ำกับข่าว'),
          result('https://broken.example.com/x', 'หน้าเปิดไม่ได้', false, 'สรุปจากผลค้นหา'),
        ];
      return [result('https://stats.example.org/waste', 'สถิติขยะ')];
    },
    read: async (url) => {
      read.push(url);
      if (url.includes('broken')) throw new Error('WEB_TIMEOUT');
      return {
        url,
        text: `หัวข้อหน้า\nการลดขยะในงานอบรม ใช้แก้วส่วนตัว ลดขยะได้ 30 เปอร์เซ็นต์ (${url})\nเมนูอื่น`,
      };
    },
    ...overrides,
  };
  return { deps, asked, searched, read, progress };
}

test('research plans queries, reads official pages first, asks what is missing, and numbers the sources', async () => {
  const t = fakeDeps();
  const found = await gatherResearch('ลดขยะในงานอบรมอย่างไร', t.deps, {
    signal: new AbortController().signal,
  });
  // The query with an email never reaches the search; a repeated query is not searched twice.
  assert.deepEqual(t.searched, [
    'ลดขยะ งานอบรม',
    'green meeting guideline',
    'ลดขยะในงานอบรมอย่างไร',
    'ปริมาณขยะ งานประชุม สถิติ',
  ]);
  assert.equal(found.rounds, 2);
  assert.equal(t.asked.length, 2, 'one search plan and one gap check');
  assert.ok(!t.read.some((url) => url.includes('cmu.ac.th')), 'the CMU intranet is never opened');
  assert.equal(t.read[0], 'https://www.pcd.go.th/green', 'official sites are read first');
  assert.deepEqual(
    found.sources.map((s) => [s.n, s.url, s.snippetOnly]),
    [
      [1, 'https://www.pcd.go.th/green', false],
      [2, 'https://news.example.com/green#top', false],
      [3, 'https://stats.example.org/waste', false],
      [4, 'https://broken.example.com/x', true],
    ],
  );
  assert.match(found.sources[0].excerpt, /30 เปอร์เซ็นต์/);
  assert.doesNotMatch(found.sources[0].excerpt, /เมนูอื่น/, 'only the lines that match the request are kept');
  assert.equal(found.sources[3].excerpt, 'สรุปจากผลค้นหา');
  assert.match(
    found.evidence,
    /## \[1\] กรมควบคุมมลพิษ \[official\]\nURL: https:\/\/www\.pcd\.go\.th\/green/,
  );
  assert.match(found.evidence, /ผลค้นหาเท่านั้น/);
  assert.deepEqual(t.progress, [
    'วางแผนการค้นคว้า',
    'ค้นรอบ 1: 3 คำค้น',
    'อ่าน 3 หน้า',
    'ตรวจว่ายังขาดเรื่องใด',
    'ค้นรอบ 2: 1 คำค้น',
    'อ่าน 1 หน้า',
  ]);
});

test('a failed search plan still searches the request itself, and "enough" ends the research early', async () => {
  let gapChecks = 0;
  const t = fakeDeps({
    ask: async (prompt) => {
      if (prompt.startsWith('You plan')) throw new Error('AI_QUOTA');
      gapChecks++;
      return '{"enough": true}';
    },
  });
  const found = await gatherResearch('ลดขยะในงานอบรม', t.deps, { signal: new AbortController().signal });
  assert.deepEqual(t.searched, ['ลดขยะในงานอบรม']);
  assert.equal(found.rounds, 1);
  assert.equal(gapChecks, 1);
  assert.ok(found.sources.length >= 2);
});

test('a busy search front is waited for once; a request the privacy gate stops is never searched', async () => {
  let calls = 0;
  const waits: number[] = [];
  const t = fakeDeps({
    sleep: async (ms) => void waits.push(ms),
    ask: async () => '{"queries": ["ลดขยะ งานอบรม"]}',
    search: async () => {
      if (calls++ === 0) throw new Error('WEB_SEARCH_BUSY');
      return [result('https://www.pcd.go.th/green', 'กรมควบคุมมลพิษ', true)];
    },
  });
  const found = await gatherResearch('ลดขยะ', t.deps, { signal: new AbortController().signal });
  assert.deepEqual(waits, [3_000]);
  assert.equal(found.sources[0].url, 'https://www.pcd.go.th/green');

  const blocked = fakeDeps();
  await assert.rejects(
    gatherResearch('ส่งให้ a@b.com', blocked.deps, { signal: new AbortController().signal }),
    /PRIVACY_REVIEW_REQUIRED/,
  );
  assert.equal(blocked.searched.length, 0);
});

test('cancelling stops the research; running out of time keeps what was found', async () => {
  const stop = new AbortController();
  const t = fakeDeps({
    search: async (query) => {
      stop.abort();
      return [result('https://www.pcd.go.th/' + encodeURIComponent(query), 'หน้า', true)];
    },
  });
  await assert.rejects(gatherResearch('ลดขยะ', t.deps, { signal: stop.signal }), /CANCELLED/);

  const slow = fakeDeps({
    search: async (query, signal) => {
      await new Promise((done) => setTimeout(done, 30));
      if (signal.aborted) throw new Error('WEB_TIMEOUT');
      return [result('https://www.pcd.go.th/' + encodeURIComponent(query), 'หน้า ' + query, true)];
    },
  });
  const found = await gatherResearch('ลดขยะ', slow.deps, {
    signal: new AbortController().signal,
    gatherMs: 45,
  });
  assert.equal(found.rounds, 1);
  assert.ok(slow.searched.length < 4, 'the remaining queries are skipped');
});

test('helpers: JSON in a fenced reply, public queries, same address, evidence within its limit', () => {
  assert.deepEqual(jsonObject('ตอบ ```json\n{"a":[1]}\n```'), { a: [1] });
  assert.equal(jsonObject('ไม่มี JSON'), undefined);
  assert.equal(jsonObject('[1,2]'), undefined);
  assert.equal(publicQuery('  ลดขยะ   งานอบรม ', passAll), 'ลดขยะ งานอบรม');
  assert.equal(publicQuery('x', passAll), undefined);
  assert.equal(publicQuery('ส่ง a@b.com', noEmails), undefined);
  assert.equal(sameUrl('https://Example.com/a/#x'), sameUrl('https://example.com/a'));
  const many = Array.from({ length: 30 }, (_, i) => ({
    n: i + 1,
    title: `แหล่ง [${i}]`,
    url: `https://example.org/${i}`,
    official: false,
    excerpt: 'ข้อความ'.repeat(200),
    snippetOnly: false,
  }));
  const text = researchEvidence('คำขอ', many, '2026-12-24', 10_000);
  assert.ok(text.length <= 10_000);
  assert.match(text, /## \[1\] แหล่ง  0\n/, 'brackets in a title cannot fake a source number');
  assert.match(researchRule(4), /\[1\] to \[4\]/);
  assert.match(researchRule(0), /found no usable page/);
});

test('researchDeps calls the AI gateway with a short, light request and keeps the intranet out', async () => {
  const calls: { url: string; body?: any; auth?: string }[] = [];
  const http = (async (input: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      url: String(input),
      ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}),
      auth: headers.authorization,
    });
    if (String(input).includes('/search?')) {
      if (String(input).includes('busy')) return new Response('{}', { status: 429 });
      return Response.json({
        query: 'q',
        cached: false,
        at: '',
        results: [result('https://a.example/', 'A')],
      });
    }
    return Response.json({ choices: [{ message: { content: '{"queries":[]}' } }] });
  }) as typeof fetch;
  const scope = webScope({ blockedDomains: ['cmu.ac.th'], blockedRanges: [], allowedHosts: [] });
  const fetched: string[] = [];
  const deps = researchDeps({
    baseUrl: 'http://127.0.0.1:8787/v1/',
    model: 'step-chat',
    token: 'synthetic-token',
    searchUrl: 'http://127.0.0.1:8890',
    searchToken: 'search-token',
    privacy: passAll,
    http,
    scope,
    fetchPage: (async (url: string) => {
      fetched.push(url);
      return { url, text: '<main><p>เนื้อหาสังเคราะห์</p></main>' };
    }) as any,
  });
  const signal = new AbortController().signal;
  assert.equal(await deps.ask('prompt', signal), '{"queries":[]}');
  assert.equal(calls[0].url, 'http://127.0.0.1:8787/v1/chat/completions');
  assert.equal(calls[0].auth, 'Bearer synthetic-token');
  assert.equal(calls[0].body.model, 'step-chat');
  assert.equal(calls[0].body.max_tokens, 1500);
  assert.deepEqual(calls[0].body.reasoning, { effort: 'low' });
  assert.equal((await deps.search('ลดขยะ', signal))[0].url, 'https://a.example/');
  assert.equal(calls[1].url, 'http://127.0.0.1:8890/search?q=' + encodeURIComponent('ลดขยะ'));
  assert.equal(calls[1].auth, 'Bearer search-token');
  await assert.rejects(deps.search('busy', signal), /WEB_SEARCH_BUSY/);
  assert.match((await deps.read('https://a.example/', signal)).text, /เนื้อหาสังเคราะห์/);
  await assert.rejects(deps.read('https://www.cmu.ac.th/x', signal), /WEB_ADDRESS_BLOCKED/);
  assert.deepEqual(fetched, ['https://a.example/']);
  assert.equal(deps.allowed('https://news.cmu.ac.th/'), false);
  assert.throws(() =>
    researchDeps({ baseUrl: 'x', model: 'm', searchUrl: 'https://search.example', privacy: passAll }),
  );
});

// The whole turn with the real engine and a synthetic provider: the request is stored once while searching, the
// report run sees the sources as the conversation's file and the host rule, and the answer lands in the conversation.
test('a research turn stores the request, attaches the sources and writes the report with the engine', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-deep-research-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const prompts: { system: string; prompt: string }[] = [];
  const runtime: Runtime = async () => ({
    adapter: {
      run: async (prompt: string, _c: unknown, context: any) => {
        prompts.push({ system: context.system || '', prompt });
        return '## สรุป\nใช้แก้วส่วนตัวลดขยะได้ 30 เปอร์เซ็นต์ [1]\n\n## แหล่งอ้างอิง\n[1] [กรมควบคุมมลพิษ](https://www.pcd.go.th/green)';
      },
    } as any,
    context: { cwd: files, env: {} },
  });
  const engine = await createEngine({
    dataDir: dir,
    runtime,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files },
    publicSearch: async () => '',
  });
  engine.store.put('connection', 'central', {
    id: 'central',
    provider: 'compatible',
    mode: 'api',
    ready: true,
  });
  try {
    const session = engine.store.create('central', 'cc');
    const question = 'แนวทางลดขยะในงานอบรมของหน่วยงานรัฐ';
    let seenWhileSearching: unknown[] = [];
    const t = fakeDeps({
      privacy: (text) => engine.harness.privacy(text),
      search: async () => {
        seenWhileSearching = engine.store.session(session.id).messages.map((m) => m.role);
        return [result('https://www.pcd.go.th/green', 'กรมควบคุมมลพิษ', true)];
      },
    });
    const done = await researchTurn({
      engine,
      sessionId: session.id,
      text: question,
      deps: t.deps,
      signal: new AbortController().signal,
    });
    assert.equal(done, true);
    assert.deepEqual(seenWhileSearching, ['user'], 'the request shows while the web is searched');
    const after = engine.store.session(session.id);
    assert.equal(after.status, 'review', JSON.stringify(after.runs?.at(-1)));
    assert.deepEqual(
      after.messages.map((m) => m.role),
      ['user', 'assistant'],
    );
    assert.deepEqual(after.messages[0].files, [{ name: RESEARCH_FILE }]);
    assert.equal(after.files?.at(-1)?.name, RESEARCH_FILE);
    assert.match(after.files!.at(-1)!.text, /pcd\.go\.th\/green/);
    const last = prompts.at(-1)!;
    assert.match(last.system, /Deep Research turn/);
    assert.match(last.prompt + last.system, /30 เปอร์เซ็นต์/);
    assert.match(after.messages[1].text, /\[1\]/);
    assert.match(t.progress.at(-1)!, /เขียนรายงานจาก 1 แหล่ง/);

    // Cancelled while searching: no report run, the conversation ends cancelled.
    const before = prompts.length;
    const stop = new AbortController();
    const second = engine.store.create('central', 'cc');
    const cancelled = await researchTurn({
      engine,
      sessionId: second.id,
      text: question,
      deps: fakeDeps({
        privacy: (text) => engine.harness.privacy(text),
        search: async () => {
          stop.abort();
          return [];
        },
      }).deps,
      signal: stop.signal,
    });
    assert.equal(cancelled, false);
    assert.equal(engine.store.session(second.id).status, 'cancelled');
    assert.equal(prompts.length, before);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('research limits: a few a day per person, a few at once on the machine, from the environment', () => {
  let now = Date.parse('2026-12-24T03:00:00Z');
  const limits = new ResearchLimits({ perDay: 2, maxRunning: 1, now: () => now });
  const release = limits.take('a');
  assert.throws(
    () => limits.take('b'),
    (e: any) => e instanceof GatewayError && e.code === 'RESEARCH_BUSY',
  );
  release();
  release();
  assert.equal(limits.active, 0, 'giving a slot back twice counts once');
  limits.take('a')();
  assert.throws(() => limits.take('a'), /RESEARCH_DAILY_LIMIT/);
  assert.deepEqual(limits.status('a'), { enabled: true, perDay: 2, leftToday: 0 });
  now += 24 * 3600_000;
  assert.equal(limits.status('a').leftToday, 2, 'a new Thai day starts fresh');
  assert.throws(() => new ResearchLimits({ perDay: 0, maxRunning: 1 }).take('a'), /RESEARCH_DISABLED/);
  assert.deepEqual(researchLimitsFromEnv({}), { perDay: 10, maxRunning: 3 });
  assert.deepEqual(researchLimitsFromEnv({ STEP_RESEARCH_PER_DAY: '0', STEP_RESEARCH_MAX_RUNNING: 'x' }), {
    perDay: 0,
    maxRunning: 3,
  });
});

test('a research run holds a machine slot until it finishes; without limits it is refused', async () => {
  let finish!: () => void;
  const manager = {
    get: async () => ({}),
    newConversation: async () => ({ sessionId: 's1' }),
    events: () => () => {},
    onEvent: () => {},
    subscribe: async () => () => {},
    ask: (_a: string, _w: string, _input: unknown, dispatched: () => void) =>
      new Promise((done) => {
        dispatched();
        finish = () => done({ sessionId: 's1', status: 'review', answer: 'รายงาน', sources: [] });
      }),
  } as any;
  const runs = new RunService(manager, () => {});
  await assert.rejects(
    runs.start('u1', 'ws', { text: 'ค้น', sessionId: 's1', workflow: 'research' }),
    /RESEARCH_DISABLED/,
  );
  const limits = new ResearchLimits({ perDay: 5, maxRunning: 1 });
  runs.setResearchLimits(limits);
  const run = await runs.start('u1', 'ws', { text: 'ค้น', sessionId: 's1', workflow: 'research' });
  assert.equal(limits.active, 1);
  assert.equal(JSON.stringify(run).includes('release'), false, 'the slot never shows in the run');
  await assert.rejects(
    runs.start('u2', 'ws', { text: 'ค้น', sessionId: 's2', workflow: 'research' }),
    /RESEARCH_BUSY/,
  );
  finish();
  await new Promise((done) => setTimeout(done, 10));
  assert.equal(limits.active, 0);
});
