// ผลงาน: which files and drafts count as made by the AI. Synthetic Workspaces only; nothing is read from disk.
import assert from 'node:assert/strict';
import test from 'node:test';
import { listArtifacts, type ArtifactSources } from '../src/gateway/artifacts.ts';
import type { StoredFile } from '../src/gateway/files.ts';

const file = (name: string, modifiedAt: string): StoredFile => ({
  name,
  bytes: 1200,
  modifiedAt,
  mime: 'application/octet-stream',
  reference: name,
});
const link = (name: string) => `[${name}](step-file://${encodeURIComponent(name)})`;

function sources(owner = 'u_alice'): ArtifactSources & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async workspaces(actor) {
      asked.push(actor);
      return actor === owner ? [{ id: 'ws_home' }, { id: 'ws_team' }] : [];
    },
    async conversations(_actor, ws) {
      if (ws === 'ws_home')
        return [
          { id: 's_report', title: 'สรุปการอบรม', status: 'review', updatedAt: '2026-12-26T03:10:00.000Z' },
          {
            id: 's_memo',
            title: 'บันทึกขอใช้ห้อง',
            status: 'review',
            updatedAt: '2026-12-25T02:00:00.000Z',
            hasDraft: true,
          },
          {
            id: 's_claim',
            title: 'เรื่องเบิก',
            status: 'review',
            updatedAt: '2026-12-24T02:00:00.000Z',
            claimPacketId: 'cp_1',
          },
        ];
      return [{ id: 's_team', title: 'งานทีม', status: 'review', updatedAt: '2026-12-20T01:00:00.000Z' }];
    },
    async history(_actor, ws, sid) {
      if (sid === 's_report')
        return {
          messages: [
            { role: 'user', text: 'อ่านไฟล์แนบ', at: '2026-12-26T03:00:00.000Z' },
            // The uploaded file, named in the answer, was there before the request: not made by the AI.
            { role: 'assistant', text: 'อ่าน ' + link('ตารางเดิม.xlsx') + ' แล้ว' },
            { role: 'user', text: 'ทำเป็น Word', at: '2026-12-26T03:05:00.000Z' },
            {
              role: 'assistant',
              text: 'ทำให้แล้ว ' + link('รายงาน สรุป.docx') + ' และ ' + link('หายไป.pdf'),
            },
            { role: 'user', text: 'ส่งอีกที', at: '2026-12-26T03:09:00.000Z' },
            { role: 'assistant', text: 'ไฟล์เดิม ' + link('รายงาน สรุป.docx') },
          ],
        };
      if (sid === 's_memo') return { messages: [], draft: { documentTool: 'memo' } };
      if (sid === 's_claim')
        return {
          messages: [
            { role: 'user', text: 'ทำใบขอเบิก', at: '2026-12-24T02:00:00.000Z' },
            { role: 'assistant', text: link('ใบขอเบิก.pdf') },
          ],
        };
      assert.equal(ws, 'ws_team');
      return null;
    },
    async files(_actor, ws) {
      if (ws === 'ws_home')
        return [
          file('ตารางเดิม.xlsx', '2026-12-01T00:00:00.000Z'),
          file('รายงาน สรุป.docx', '2026-12-26T03:05:30.000Z'),
          file('ใบขอเบิก.pdf', '2026-12-24T02:00:10.000Z'),
          file('generated-image-a1b2c3.png', '2026-12-23T00:00:00.000Z'),
          file('ประกาศ.mp4', '2026-12-22T00:00:00.000Z'),
          file('รูปที่อัปโหลด.jpg', '2026-12-21T00:00:00.000Z'),
        ];
      return [file('ไม่มีลิงก์.docx', '2026-12-20T01:00:00.000Z')];
    },
  };
}

test('lists only what the AI made, newest first, with the task it came from', async () => {
  const items = await listArtifacts(sources(), 'u_alice');
  assert.deepEqual(
    items.map((i) => (i.kind === 'file' ? i.name : 'draft:' + i.title)),
    ['รายงาน สรุป.docx', 'draft:บันทึกขอใช้ห้อง', 'ใบขอเบิก.pdf', 'generated-image-a1b2c3.png', 'ประกาศ.mp4'],
  );
  const report = items[0];
  assert.equal(report.kind, 'file');
  assert.equal(report.kind === 'file' && report.sessionId, 's_report');
  assert.equal(report.kind === 'file' && report.title, 'สรุปการอบรม');
  const draft = items[1];
  assert.equal(draft.kind === 'draft' && draft.documentTool, 'memo');
});

test('a file from a claim chat has no task link, and media made without a link has none either', async () => {
  const items = await listArtifacts(sources(), 'u_alice');
  const claim = items.find((i) => i.kind === 'file' && i.name === 'ใบขอเบิก.pdf');
  assert.ok(claim && claim.kind === 'file' && claim.sessionId === undefined);
  const video = items.find((i) => i.kind === 'file' && i.name === 'ประกาศ.mp4');
  assert.ok(video && video.kind === 'file' && video.sessionId === undefined);
});

test('uploads, files no answer links and deleted files stay out', async () => {
  const names = (await listArtifacts(sources(), 'u_alice')).map((i) => (i.kind === 'file' ? i.name : ''));
  for (const name of ['ตารางเดิม.xlsx', 'หายไป.pdf', 'รูปที่อัปโหลด.jpg', 'ไม่มีลิงก์.docx'])
    assert.ok(!names.includes(name), name);
});

test('another person sees none of it', async () => {
  const s = sources();
  assert.deepEqual(await listArtifacts(s, 'u_bob'), []);
  assert.deepEqual(s.asked, ['u_bob']);
});
