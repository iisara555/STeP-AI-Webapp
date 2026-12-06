import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../harness/desktop/electron/store.ts';
import type { Harness } from '../../harness/desktop/electron/service.ts';
import { workspaceToolsHost } from '../src/workspace-tools.ts';
import { chatNotebook, keepChatNotes } from '../src/workspace/chat-notebook.ts';

// Phase 3 of the long-chat plan on the web: a per-chat notebook the engine sends with every turn, and exact reads of
// this chat's own earlier turns once a long chat has been summarized (Desktop src/chat-notes.tsx, session-history.ts).
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'step-web-notebook-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const store = new Store(':memory:');
  store.put('connection', 'central', { id: 'central', provider: 'compatible', mode: 'api', ready: true });
  const session = store.create('central', 'cc');
  const scope = {
    sessionId: session.id,
    team: 'cc',
    signal: new AbortController().signal,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    activity: () => {},
  } as any;
  const host = workspaceToolsHost(scope, { root: dir } as unknown as Harness, {
    filesDir: files,
    privacy: (text) => ({ action: 'allow', redactedText: text, findings: [] }) as any,
    history: store,
  });
  return { store, session, host, signal: new AbortController().signal };
}

test('notes are kept as on Desktop: trimmed, capped, without repeats, a kept note keeps its time', async () => {
  const { store, session } = await setup();
  keepChatNotes(
    session,
    ['  งบไม่เกิน 18,450 บาท ', 'ห้ามใช้คำว่า ด่วนที่สุด', '', 'งบไม่เกิน 18,450 บาท'],
    '2026-12-05T01:00:00Z',
  );
  store.save(session);
  const later = keepChatNotes(
    store.session(session.id),
    ['ห้ามใช้คำว่า ด่วนที่สุด', 'ก'.repeat(900)],
    '2026-12-05T02:00:00Z',
  );
  assert.deepEqual(
    later.chatNotes!.map((n) => [n.text.length, n.at]),
    [
      ['ห้ามใช้คำว่า ด่วนที่สุด'.length, '2026-12-05T01:00:00Z'],
      [500, '2026-12-05T02:00:00Z'],
    ],
  );
  later.messages.push(
    { id: 'a1', role: 'assistant', text: 'ตอบ', docSources: ['ระเบียบการเงิน', 'คู่มือพัสดุ'] } as any,
    { id: 'a2', role: 'assistant', text: 'ตอบอีก', docSources: ['ระเบียบการเงิน'] } as any,
  );
  assert.deepEqual(chatNotebook(later).documents, ['ระเบียบการเงิน', 'คู่มือพัสดุ']);
});

test('session_search reads this chat’s own earlier turns word for word', async () => {
  const t = await setup();
  const s = t.store.session(t.session.id);
  s.messages.push(
    { id: 'u1', role: 'user', text: 'โครงการอบรม AI รุ่น 1 งบ 18,450 บาท ที่ห้อง 301' } as any,
    { id: 'a1', role: 'assistant', text: 'รับทราบ' } as any,
    { id: 'u2', role: 'user', text: 'ร่างกำหนดการให้หน่อย' } as any,
  );
  t.store.save(s);
  const found: any = await t.host.execute(
    { tool: 'session_search', input: 'ห้อง 301', args: { action: 'chat' } },
    t.signal,
  );
  assert.equal(found.results[0].turn, 1);
  assert.match(found.note, /chat_read/);
  const read: any = await t.host.execute(
    { tool: 'session_search', input: '1', args: { action: 'chat_read' } },
    t.signal,
  );
  assert.equal(read.text, 'โครงการอบรม AI รุ่น 1 งบ 18,450 บาท ที่ห้อง 301');
  await assert.rejects(
    t.host.execute({ tool: 'session_search', input: '9', args: { action: 'chat_read' } }, t.signal),
    /TURN_NOT_FOUND/,
  );
});
