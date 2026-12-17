import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractStepFileImageMatches,
  extractUserMessageImages,
  isImageFileName,
  resolveWorkspaceImagePath,
  safeStepImageName,
} from '../web/src/chat-images.ts';

test('safeStepImageName accepts ASCII, Thai, and URL-encoded image names and blocks traversal or scripts', () => {
  assert.equal(safeStepImageName('diagram-01.png'), 'diagram-01.png');
  assert.equal(safeStepImageName('ภาพประกอบ%20ขั้นตอน.jpg'), 'ภาพประกอบ ขั้นตอน.jpg');
  assert.equal(safeStepImageName('chart_2.WEBP'), 'chart_2.WEBP');

  assert.equal(safeStepImageName('../secret.png'), null);
  assert.equal(safeStepImageName('sub/dir.png'), null);
  assert.equal(safeStepImageName('.hidden.png'), null);
  assert.equal(safeStepImageName('bad.svg'), null);
  assert.equal(safeStepImageName('page.html'), null);
  assert.equal(safeStepImageName('%E0%A4%A'), null);
  assert.equal(safeStepImageName('bad\0.png'), null);

  assert.equal(isImageFileName('sample.webp'), true);
  assert.equal(isImageFileName('notes.md'), false);
});

test('extractUserMessageImages splits attached images from plain user text without hiding non-image files', () => {
  assert.deepEqual(extractUserMessageImages('ช่วยสรุปภาพนี้ให้หน่อย\n\nไฟล์แนบ: photo.png, report.pdf'), {
    text: 'ช่วยสรุปภาพนี้ให้หน่อย\n\nไฟล์แนบ: report.pdf',
    images: [{ fileName: 'photo.png', alt: 'photo.png' }],
  });

  assert.deepEqual(extractUserMessageImages('ไฟล์แนบ: one.png, ภาพ%20สอง.jpg'), {
    text: '',
    images: [
      { fileName: 'one.png', alt: 'one.png' },
      { fileName: 'ภาพ สอง.jpg', alt: 'ภาพ สอง.jpg' },
    ],
  });

  assert.deepEqual(extractUserMessageImages('![ภาพจากเอกสาร](step-file://ref.png)\n\nอธิบายรูปนี้ที'), {
    text: 'อธิบายรูปนี้ที',
    images: [{ fileName: 'ref.png', alt: 'ภาพจากเอกสาร' }],
  });

  // Unknown trailing text is left intact when there are no valid images.
  assert.deepEqual(extractUserMessageImages('คำถามทั่วไป <script>alert(1)</script>'), {
    text: 'คำถามทั่วไป <script>alert(1)</script>',
    images: [],
  });
});

test('extractStepFileImageMatches finds safe step-file images and ignores traversal or HTML', () => {
  const md = [
    'นี่คือผลลัพธ์',
    '![รูปที่ 1](step-file://chart%201.png)',
    '[ดูไฟล์](step-file://second.webp)',
    '![bad](../etc/passwd.png)',
    '![xss](javascript:alert(1))',
  ].join('\n');
  assert.deepEqual(
    extractStepFileImageMatches(md).map((m) => ({ alt: m.alt, fileName: m.fileName })),
    [
      { alt: 'รูปที่ 1', fileName: 'chart 1.png' },
      { alt: 'ดูไฟล์', fileName: 'second.webp' },
    ],
  );
});

test('resolveWorkspaceImagePath prefers matching document object_path before workspace fallback', () => {
  const docs = [
    { name: 'banner.png', workspace_id: null, object_path: 'ws_11111111111111111111111111111111/banner.png' },
    {
      name: 'banner.png',
      workspace_id: 'ws_22222222222222222222222222222222',
      object_path: 'ws_22222222222222222222222222222222/banner.png',
    },
  ];
  assert.equal(
    resolveWorkspaceImagePath('banner.png', 'ws_11111111111111111111111111111111', docs, null),
    'ws_11111111111111111111111111111111/banner.png',
  );
  assert.equal(
    resolveWorkspaceImagePath(
      'banner.png',
      'ws_22222222222222222222222222222222',
      docs,
      'ws_22222222222222222222222222222222',
    ),
    'ws_22222222222222222222222222222222/banner.png',
  );
  assert.equal(
    resolveWorkspaceImagePath('ใหม่ 1.png', 'ws_11111111111111111111111111111111', docs),
    'ws_11111111111111111111111111111111/%E0%B9%83%E0%B8%AB%E0%B8%A1%E0%B9%88%201.png',
  );
  assert.equal(resolveWorkspaceImagePath('missing.png', undefined, []), null);
});
