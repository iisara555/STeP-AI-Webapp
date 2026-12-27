import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  artifactFilters,
  artifactKind,
  groupArtifacts,
  matchesArtifact,
  toArtifact,
  type Artifact,
} from '../web/src/artifacts.ts';

const ws = 'ws_' + 'a'.repeat(32);

test('a Gateway file becomes a card with the paths the web downloads and opens it by', () => {
  const item = toArtifact({
    kind: 'file',
    workspaceId: ws,
    name: 'รายงาน สรุป.docx',
    bytes: 10,
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    madeAt: '2026-12-26T03:05:30.000Z',
    sessionId: 's_report',
    title: 'สรุปการอบรม',
  });
  assert.equal(item.path, `${ws}/${encodeURIComponent('รายงาน สรุป.docx')}`);
  assert.equal(item.conversationId, `${ws}.s_report`);
  assert.equal(item.taskTitle, 'สรุปการอบรม');
  assert.equal(item.kind, 'document');
  const draft = toArtifact({
    kind: 'draft',
    workspaceId: ws,
    sessionId: 's_memo',
    title: 'บันทึก',
    madeAt: '',
  });
  assert.equal(draft.kind, 'draft');
  assert.equal(draft.path, undefined);
  assert.equal(draft.conversationId, `${ws}.s_memo`);
});

test('kinds by file type', () => {
  assert.equal(artifactKind('generated-image-1.png'), 'picture');
  assert.equal(artifactKind('ประกาศ.mp4'), 'media');
  assert.equal(artifactKind('เสียง.mp3'), 'media');
  assert.equal(artifactKind('สไลด์.pptx'), 'document');
});

const card = (id: string, kind: Artifact['kind'], madeAt: string, taskTitle?: string): Artifact => ({
  id,
  kind,
  name: id,
  madeAt,
  workspaceId: ws,
  ...(taskTitle ? { taskTitle } : {}),
});

test('only filters with something to show, and "all" only when there are two kinds', () => {
  assert.deepEqual(
    artifactFilters([card('a.docx', 'document', '')]).map((f) => f.value),
    ['document'],
  );
  assert.deepEqual(
    artifactFilters([card('a.docx', 'document', ''), card('b.png', 'picture', '')]).map((f) => f.value),
    ['all', 'document', 'picture'],
  );
});

test('search matches the file name or the task title', () => {
  const item = card('รายงาน.docx', 'document', '', 'สรุปการอบรม');
  assert.ok(matchesArtifact(item, 'อบรม'));
  assert.ok(matchesArtifact(item, 'รายงาน'));
  assert.ok(!matchesArtifact(item, 'งบประมาณ'));
});

test('groups by day like the task list, newest first', () => {
  const now = new Date(2026, 11, 27, 9, 0);
  const groups = groupArtifacts(
    [
      card('old', 'document', new Date(2026, 9, 1).toISOString()),
      card('today', 'document', new Date(2026, 11, 27, 8).toISOString()),
      card('yesterday', 'document', new Date(2026, 11, 26, 8).toISOString()),
      card('week', 'document', new Date(2026, 11, 22).toISOString()),
    ],
    now,
  );
  assert.deepEqual(
    groups.map((g) => [g.label, g.items.map((i) => i.id)]),
    [
      ['วันนี้', ['today']],
      ['เมื่อวาน', ['yesterday']],
      ['7 วันที่ผ่านมา', ['week']],
      ['เก่ากว่านั้น', ['old']],
    ],
  );
});
