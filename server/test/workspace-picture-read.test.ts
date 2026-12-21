import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, symlink, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine, serverPolicy, type Runtime } from '../src/engine.ts';
import { WORKSPACE_INSTRUCTIONS, workspaceInstructions, workspaceToolsHost } from '../src/workspace-tools.ts';
import { workspaceFileReference, resolveWorkspaceFile } from '../src/workspace-file-references.ts';
import { PICTURE_MAX_BYTES, pictureMime, readPicture } from '../src/workspace/picture-reader.ts';

/** A JPEG's first bytes, then filler: the reader looks only at the start, never decodes. */
const jpeg = (size: number) => {
  const bytes = new Uint8Array(size);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes;
};

async function hostWith(readPictureOption?: Parameters<typeof workspaceToolsHost>[2]['readPicture']) {
  const dir = await mkdtemp(join(tmpdir(), 'step-workspace-picture-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    publicSearch: async () => '',
  });
  const controller = new AbortController();
  const privacy = (text: string) => ({
    action: 'pass',
    redactedText: text.replace(/0812345678/g, '[โทรศัพท์]').replace(/\d{13}/g, '[หมายเลขบัตรถูกปิดบัง]'),
  });
  const makeHost = () =>
    workspaceToolsHost(
      {
        query: 'q',
        request: 'q',
        sessionId: 's',
        team: 'cc',
        connection: {} as any,
        contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
        signal: controller.signal,
        cancel() {},
        activity() {},
        search: async () => '',
      },
      engine.harness,
      {
        filesDir: files,
        privacy,
        ...(readPictureOption ? { readPicture: readPictureOption } : {}),
      },
    );
  let host = makeHost();
  const run = (input: string, args?: Record<string, unknown>) =>
    host.execute(
      { tool: 'files', input, ...(args ? { args } : {}) } as any,
      controller.signal,
    ) as Promise<any>;
  return {
    files,
    run,
    newTurn: () => {
      host = makeHost();
    },
    instructions: () => workspaceInstructions(files, privacy),
    done: async () => {
      engine.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('a receipt photo over the text limit is read by the picture reader, once per run, through the privacy check', async () => {
  const sent: number[] = [];
  const t = await hostWith(async (bytes) => {
    sent.push(bytes.length);
    return { text: 'ใบเสร็จรับเงิน\nร้านทดสอบ โทร 0812345678\nรวม 1,250.00 บาท', model: 'synthetic' };
  });
  try {
    // 3.17 MB, as the phone photo that failed with CONTEXT_LIMIT on 2026-12-18.
    await writeFile(join(t.files, 'ใบเสร็จ-20261218-141158.jpg'), jpeg(3_173_907));
    const first = await t.run('ใบเสร็จ-20261218-141158.jpg');
    assert.match(first.text, /รวม 1,250\.00 บาท/);
    assert.match(first.text, /\[โทรศัพท์\]/);
    assert.doesNotMatch(first.text, /0812345678/);
    assert.match(first.picture, /ยังไม่ได้ตรวจเทียบ/);
    await t.run('ใบเสร็จ-20261218-141158.jpg', { offset: 0 });
    assert.deepEqual(sent, [3_173_907], 'paging reuses the one reading');
  } finally {
    await t.done();
  }
});

test('an earlier image with a redacted filename remains readable on a later turn using a safe reference', async () => {
  const calls: number[] = [];
  const t = await hostWith(async (bytes) => {
    calls.push(bytes.length);
    return { text: 'ต้นเรื่องสังเคราะห์ โทร 0812345678' };
  });
  const name = 'messageImage_1234567890123 (2).jpg';
  const reference = workspaceFileReference(name);
  try {
    await writeFile(join(t.files, name), jpeg(100));
    assert.match(t.instructions(), new RegExp(reference.replace(/\./g, '\\.')));
    assert.doesNotMatch(t.instructions(), /1234567890123|This Workspace has no files yet/);
    const first = await t.run(reference);
    assert.equal(first.path, reference);
    assert.match(first.text, /ต้นเรื่องสังเคราะห์/);
    assert.doesNotMatch(JSON.stringify(first), /1234567890123|0812345678/);
    await t.run(reference);
    assert.deepEqual(calls, [100]);
    t.newTurn();
    const later = await t.run(reference);
    assert.equal(later.text, first.text);
    assert.deepEqual(calls, [100, 100], 'a later run reads the stored source without a new image upload');
    const legacy = await t.run('messageImage_[หมายเลขบัตรถูกปิดบัง] (2).jpg');
    assert.equal(legacy.path, reference);
    assert.equal(legacy.text, first.text);
  } finally {
    await t.done();
  }
});

test('the engine can reread a stored source on a follow-up with no new image, through the real privacy gate', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-picture-follow-up-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const name = 'messageImage_1234567890123 (2).jpg';
  const reference = workspaceFileReference(name);
  await writeFile(join(files, name), jpeg(100));
  const reads: number[] = [];
  const systems: string[] = [];
  const runtime: Runtime = async () => ({
    adapter: {
      run: async (prompt: string, _connection: unknown, context: any) => {
        if (!context.system?.includes('Tools in this Cloud Workspace')) return 'Synthetic response';
        systems.push(context.system);
        if (!prompt.includes('<tool_results>'))
          return '```step-tool\n' + JSON.stringify({ tool: 'files', input: reference }) + '\n```';
        assert.match(prompt, /SYNTHETIC SOURCE/);
        return 'Read the synthetic source from the stored picture.';
      },
    } as any,
    context: { cwd: files, env: {} },
  });
  const policy = serverPolicy({ workspaceTools: true });
  policy.features.vision = true;
  const engine = await createEngine({
    dataDir: dir,
    runtime,
    policy,
    publicSearch: async () => '',
    workspaceTools: {
      filesDir: files,
      readPicture: async (bytes) => {
        reads.push(bytes.length);
        return { text: 'SYNTHETIC SOURCE' };
      },
    },
  });
  engine.store.put('connection', 'central', {
    id: 'central',
    provider: 'compatible',
    mode: 'api',
    ready: true,
  });
  try {
    const session = engine.store.create('central', 'cc');
    await engine.work.run(
      session.id,
      'Read this source picture\n\nไฟล์แนบ: ' + reference,
      '',
      true,
      undefined,
      'chat',
    );
    await engine.work.run(session.id, 'Read the same source picture again', '', true, undefined, 'chat');
    assert.deepEqual(reads, [100, 100]);
    assert.equal(engine.store.session(session.id).messages.filter((m) => m.role === 'assistant').length, 2);
    assert.ok(systems.length >= 4);
    assert.ok(systems.every((system) => system.includes(reference) && !system.includes('1234567890123')));
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('ambiguous redactions and references outside the workspace never choose or read a picture', async () => {
  let calls = 0;
  const t = await hostWith(async () => {
    calls++;
    return { text: 'must not be read' };
  });
  const outside = await mkdtemp(join(tmpdir(), 'step-picture-outside-'));
  try {
    await writeFile(join(t.files, 'messageImage_1234567890123.jpg'), jpeg(100));
    await writeFile(join(t.files, 'messageImage_2345678901234.jpg'), jpeg(100));
    await assert.rejects(() => t.run('messageImage_[หมายเลขบัตรถูกปิดบัง].jpg'), /FILE_REFERENCE_AMBIGUOUS/);
    await writeFile(join(outside, 'outside.jpg'), jpeg(100));
    await symlink(join(outside, 'outside.jpg'), join(t.files, 'linked.jpg'));
    await link(join(outside, 'outside.jpg'), join(t.files, 'hard.jpg'));
    await assert.rejects(() => t.run(workspaceFileReference('outside.jpg')), /FILE_NOT_FOUND/);
    await assert.rejects(() => t.run(workspaceFileReference('linked.jpg')), /FILE_NOT_FOUND/);
    await assert.rejects(() => t.run(workspaceFileReference('hard.jpg')), /INVALID_PATH/);
    // A real filename that collides with another file's opaque locator must not pick either file.
    const collision = workspaceFileReference('messageImage_1234567890123.jpg');
    await writeFile(join(t.files, collision), jpeg(100));
    await assert.rejects(() => t.run(collision), /FILE_REFERENCE_AMBIGUOUS/);
    assert.throws(
      () =>
        resolveWorkspaceFile(outside, workspaceFileReference('messageImage_1234567890123.jpg'), (text) => ({
          action: 'pass',
          redactedText: text,
        })),
      /FILE_NOT_FOUND/,
    );
    assert.equal(calls, 0);
  } finally {
    await t.done();
    await rm(outside, { recursive: true, force: true });
  }
});

test('pictures the reader cannot take fail with their own codes, never CONTEXT_LIMIT', async () => {
  const t = await hostWith(async () => ({ text: 'x' }));
  const none = await hostWith();
  try {
    await writeFile(join(t.files, 'big.jpg'), jpeg(PICTURE_MAX_BYTES + 1));
    await assert.rejects(() => t.run('big.jpg'), /PICTURE_TOO_LARGE/);
    await writeFile(join(none.files, 'a.png'), jpeg(10));
    await assert.rejects(() => none.run('a.png'), /PICTURE_READ_UNAVAILABLE/);
    for (let i = 0; i < 6; i++) await writeFile(join(t.files, `p${i}.jpg`), jpeg(100));
    for (let i = 0; i < 5; i++) await t.run(`p${i}.jpg`);
    await assert.rejects(() => t.run('p5.jpg'), /TOOL_OUTPUT_LIMIT/);
  } finally {
    await t.done();
    await none.done();
  }
});

test('readPicture sends the picture to the organization AI by its bytes and maps failures to codes', async () => {
  const grant = { baseUrl: 'http://gateway.test/v1/', model: 'step-chat', token: 'synthetic-token' };
  let body: any;
  let url = '';
  const ok = (async (input: string, init: RequestInit) => {
    url = input;
    body = JSON.parse(String(init.body));
    return Response.json({
      model: 'anthropic/claude-haiku-5.5',
      choices: [{ message: { content: ' อ่านได้ ' } }],
    });
  }) as typeof fetch;
  const reading = await readPicture(grant, jpeg(64), new AbortController().signal, ok);
  assert.deepEqual(reading, { text: 'อ่านได้', model: 'anthropic/claude-haiku-5.5' });
  assert.equal(url, 'http://gateway.test/v1/chat/completions');
  assert.equal(body.model, 'step-chat');
  assert.equal(body.stream, false);
  const parts = body.messages[0].content;
  assert.equal(parts[1].type, 'image_url');
  assert.match(parts[1].image_url.url, /^data:image\/jpeg;base64,/);
  assert.doesNotMatch(JSON.stringify(body), /ใบเสร็จ-/, 'the file name never leaves the server');

  const status = (code: number) =>
    (async () => new Response('{}', { status: code })) as unknown as typeof fetch;
  const signal = new AbortController().signal;
  await assert.rejects(() => readPicture(grant, jpeg(64), signal, status(429)), /AI_QUOTA/);
  await assert.rejects(() => readPicture(grant, jpeg(64), signal, status(500)), /PICTURE_READ_FAILED/);
  await assert.rejects(
    () => readPicture(grant, new Uint8Array([1, 2, 3, 4]), signal, ok),
    /ATTACH_UNSUPPORTED/,
  );
  await assert.rejects(
    () => readPicture(grant, jpeg(PICTURE_MAX_BYTES + 1), signal, ok),
    /PICTURE_TOO_LARGE/,
  );
  assert.equal(pictureMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), 'image/png');
});

test('the Workspace instructions keep internal codes out of answers', () => {
  assert.match(WORKSPACE_INSTRUCTIONS, /never write them in the answer/);
  assert.match(WORKSPACE_INSTRUCTIONS, /Pictures \(\.jpg/);
});
