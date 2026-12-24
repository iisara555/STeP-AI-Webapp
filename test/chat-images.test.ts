import assert from 'node:assert/strict';
import test from 'node:test';
import { workspaceFileReference } from '../server/src/workspace-file-references.ts';
import {
  extractStepFileImageMatches,
  extractStepFileMediaMatches,
  extractUserMessageImages,
  isImageFileName,
  resolveWorkspaceImagePath,
  resolveWorkspaceMediaPath,
  safeStepImageName,
  safeStepMediaName,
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

test('legacy redacted image names and parentheses remain recognizable without allowing unsafe paths', () => {
  const name = 'messageImage_[หมายเลขบัตรถูกปิดบัง] (2).jpg';
  assert.equal(safeStepImageName(name), name);
  assert.deepEqual(extractUserMessageImages('อันนี้คือต้นเรื่อง\n\nไฟล์แนบ: ' + name), {
    text: 'อันนี้คือต้นเรื่อง',
    images: [{ fileName: name, alt: name }],
  });
  assert.equal(safeStepImageName('../' + name), null);
  assert.equal(safeStepImageName('unrecognized[mask].jpg'), null);
  assert.deepEqual(
    extractStepFileImageMatches('![ภาพ](step-file://sample%20(2).jpg)').map((image) => image.fileName),
    ['sample (2).jpg'],
  );
});

test('opaque and legacy references resolve uniquely in the conversation workspace', () => {
  const ws = 'ws_' + '1'.repeat(32);
  const other = 'ws_' + '2'.repeat(32);
  const name = 'messageImage_1234567890123 (2).jpg';
  const legacy = 'messageImage_[หมายเลขบัตรถูกปิดบัง] (2).jpg';
  const reference = workspaceFileReference(name);
  const docs = [
    {
      name,
      workspace_id: null,
      object_path: `${other}/${encodeURIComponent(name)}`,
      file_reference: reference,
    },
    { name, workspace_id: null, object_path: `${ws}/${encodeURIComponent(name)}`, file_reference: reference },
  ];
  assert.equal(resolveWorkspaceImagePath(reference, ws, docs), docs[1].object_path);
  assert.equal(resolveWorkspaceImagePath(legacy, ws, docs), docs[1].object_path);
  assert.equal(resolveWorkspaceImagePath(reference, ws, docs.slice(0, 1)), null);
  assert.equal(resolveWorkspaceImagePath(legacy, ws, docs.slice(0, 1)), null);
  assert.equal(resolveWorkspaceImagePath(reference, undefined, docs), null);
  assert.equal(resolveWorkspaceImagePath(reference, ws, []), null);
  const collision = {
    name: 'messageImage_2345678901234 (2).jpg',
    workspace_id: null,
    object_path: `${ws}/second.jpg`,
  };
  assert.equal(resolveWorkspaceImagePath(legacy, ws, [docs[1], collision]), null);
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

test('speech and videos the AI made show as players; other links and unsafe names stay plain', () => {
  const md =
    'ฟังได้ที่นี่ [เสียงพูด](step-file://speech-a1b2c3.mp3) และ [วิดีโอ](step-file://video%20(2).mp4) ' +
    '[ไฟล์](step-file://notes.md) [x](step-file://..%2Fsecret.mp3) ![ภาพ](step-file://a.png)';
  const media = extractStepFileMediaMatches(md);
  assert.deepEqual(
    media.map((m) => [m.kind, m.fileName, m.alt]),
    [
      ['audio', 'speech-a1b2c3.mp3', 'เสียงพูด'],
      ['video', 'video (2).mp4', 'วิดีโอ'],
    ],
  );
  assert.equal(safeStepMediaName('.hidden.mp3'), null);
  assert.equal(safeStepMediaName('a/b.mp4'), null);
  assert.equal(
    resolveWorkspaceMediaPath('speech-a1b2c3.mp3', 'ws_' + 'a'.repeat(32), []),
    `ws_${'a'.repeat(32)}/speech-a1b2c3.mp3`,
  );
  assert.equal(resolveWorkspaceMediaPath('notes.md', 'ws_' + 'a'.repeat(32), []), null);
});
