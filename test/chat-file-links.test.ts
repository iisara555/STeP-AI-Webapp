import assert from 'node:assert/strict';
import test from 'node:test';
import { extractStepFileLinks, officeFileKind, safeStepFileName } from '../web/src/chat-file-links.ts';
import { workspaceFilePath } from '../web/src/WorkspaceFileCard.tsx';

test('office-file and web-page links in an answer become cards; pictures and unsafe names stay as they are', () => {
  const answer = [
    'ทำไฟล์ให้แล้ว',
    `[รายงาน.docx](step-file://${encodeURIComponent('รายงาน.docx')})`,
    '[สไลด์ (2).pptx](step-file://สไลด์ (2).pptx)',
    '![ภาพ](step-file://ภาพ.png)',
    '[ไม่ปลอดภัย](step-file://../x.pdf)',
    '[หน้าเว็บ](step-file://a.html)',
    '[สคริปต์](step-file://a.js)',
  ].join('\n');
  assert.deepEqual(
    extractStepFileLinks(answer).map((m) => m.fileName),
    ['รายงาน.docx', 'สไลด์ (2).pptx', 'a.html'],
  );
  const first = extractStepFileLinks(answer)[0];
  assert.equal(answer.slice(first.index, first.index + first.length).startsWith('[รายงาน.docx]'), true);
  assert.equal(safeStepFileName('.hidden.pdf'), null);
  assert.equal(safeStepFileName('%E0%A4'), null);
  assert.deepEqual(['a.docx', 'a.PDF', 'a.pptx', 'a.xlsx', 'a.html'].map(officeFileKind), [
    'word',
    'pdf',
    'slides',
    'sheet',
    'web',
  ]);
});

test('a file card downloads the synced record of its own Workspace, else the file by name', () => {
  const ws = 'ws_' + '0'.repeat(32);
  const docs = [
    { name: 'รายงาน.docx', workspace_id: null, object_path: `${ws}/abc-รายงาน.docx` },
    { name: 'รายงาน.docx', workspace_id: null, object_path: `ws_${'1'.repeat(32)}/other.docx` },
  ] as any;
  assert.equal(workspaceFilePath('รายงาน.docx', ws, docs), `${ws}/abc-รายงาน.docx`);
  assert.equal(workspaceFilePath('ใหม่.pdf', ws, docs), `${ws}/${encodeURIComponent('ใหม่.pdf')}`);
  assert.equal(workspaceFilePath('ใหม่.pdf', undefined, []), null);
});
