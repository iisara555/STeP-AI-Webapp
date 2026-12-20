import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KnowledgeEditor } from '../src/gateway/knowledge-editor.ts';

// Synthetic documents only: no real staff, document or organization data.
const entry = (id: string, title: string) =>
  [
    `  ${id}:`,
    `    title: "${title}"`,
    `    keywords: [ทดสอบ]`,
    `    path: docs/knowledge/${id}.md`,
    '    status: active',
    '',
  ].join('\n');

async function harness(dir: string, docs: Record<string, string>) {
  await mkdir(join(dir, 'manifest'), { recursive: true });
  await mkdir(join(dir, 'docs', 'knowledge'), { recursive: true });
  await writeFile(
    join(dir, 'manifest', 'documents.yaml'),
    'documents:\n' +
      Object.keys(docs)
        .map((id) => entry(id, `เอกสารสังเคราะห์ ${id}`))
        .join('\n'),
  );
  for (const [id, text] of Object.entries(docs))
    await writeFile(join(dir, 'docs', 'knowledge', `${id}.md`), text);
}

test('managed knowledge follows Harness updates, keeps web edits, web-only documents and withdrawals', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-follow-'));
  try {
    const hub = join(root, 'harness');
    const dataRoot = join(root, 'data');
    await harness(hub, {
      'syn-channels': '# ช่องทาง\n\nขอสลิปผ่านระบบเดิม\n',
      'syn-rooms': '# ห้องประชุม\n\nจองผ่านแบบฟอร์ม\n',
      'syn-leave': '# การลา\n\nยื่นผ่านระบบลา\n',
    });
    const editor = new KnowledgeEditor({ dataRoot, activeRoot: () => hub });
    const current = (rel: string) => readFile(join(dataRoot, 'knowledge-pack', 'current', rel), 'utf8');

    // Nothing is managed yet: the Harness is read directly, so there is nothing to follow.
    assert.equal(await editor.followHarness(hub), undefined);

    const added = await editor.save(
      undefined,
      { title: 'เอกสารภายในสังเคราะห์', keywords: ['ภายใน'], content: '# ภายใน\n\nเฉพาะเว็บ\n' },
      'root@step.example',
    );
    await editor.save(
      'syn-rooms',
      { title: 'ห้องประชุมสังเคราะห์', keywords: ['ห้อง'], content: '# ห้องประชุม\n\nแก้จากเว็บ\n' },
      'root@step.example',
    );
    await editor.withdraw('syn-leave', 'root@step.example');
    assert.equal(added.version, 2);

    // The Harness is updated later (a new release is deployed): one changed document, one edited here, one new.
    await harness(hub, {
      'syn-channels': '# ช่องทาง\n\nขอสลิปผ่านระบบใหม่\n',
      'syn-rooms': '# ห้องประชุม\n\nฉบับ Harness ใหม่\n',
      'syn-leave': '# การลา\n\nฉบับ Harness ใหม่\n',
      'syn-holidays': '# วันหยุด\n\nวันหยุดเพิ่มเติม\n',
    });
    const followed = await editor.followHarness(hub);
    assert.ok(followed);
    assert.deepEqual(followed.changed, ['docs/knowledge/syn-channels.md', 'docs/knowledge/syn-holidays.md']);
    assert.match(await current('docs/knowledge/syn-channels.md'), /ระบบใหม่/);
    assert.match(await current('docs/knowledge/syn-holidays.md'), /วันหยุดเพิ่มเติม/);
    assert.match(await current('docs/knowledge/syn-rooms.md'), /แก้จากเว็บ/, 'a web edit is kept');
    const yaml = await current('manifest/documents.yaml');
    assert.match(yaml, /title: "ห้องประชุมสังเคราะห์"/);
    assert.match(yaml, /syn-leave:\n(?: {4}.*\n)*? {4}status: withdrawn/, 'a web withdrawal is kept');
    assert.match(yaml, /title: "เอกสารภายในสังเคราะห์"/, 'a document added on the web is kept');
    const history = await editor.history();
    assert.equal(history.current, followed.version);
    assert.equal(history.versions[0].by, 'system');
    assert.match(history.versions[0].note, /อัปเดตจาก Harness: syn-channels, syn-holidays/);

    // Nothing new in the Harness: no new version.
    assert.equal(await editor.followHarness(hub), undefined);
    assert.equal((await editor.history()).versions.length, history.versions.length);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Windows line endings in a managed version are not counted as changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-follow-crlf-'));
  try {
    const hub = join(root, 'harness');
    const dataRoot = join(root, 'data');
    await harness(hub, { 'syn-a': '# A\n\nเหมือนเดิม\n', 'syn-b': '# B\n\nเดิม\n' });
    const editor = new KnowledgeEditor({ dataRoot, activeRoot: () => hub });
    await editor.save(
      undefined,
      { title: 'เพิ่มสังเคราะห์', keywords: [], content: '# เพิ่ม\n' },
      'root@step.example',
    );
    const v2 = join(dataRoot, 'knowledge-org', 'versions', '0002');
    await writeFile(join(v2, 'docs/knowledge/syn-a.md'), '# A\r\n\r\nเหมือนเดิม\r\n');
    await writeFile(join(hub, 'docs/knowledge/syn-b.md'), '# B\n\nใหม่\n');
    const followed = await editor.followHarness(hub);
    assert.deepEqual(followed?.changed, ['docs/knowledge/syn-b.md']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
