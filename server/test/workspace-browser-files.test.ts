import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine, serverPolicy } from '../src/engine.ts';
import { workspaceFileReference } from '../src/workspace-file-references.ts';
import { TASK_BROWSER_FILE_INSTRUCTIONS, workspaceInstructions } from '../src/workspace-tools.ts';

// The runtime's part of task browser files: names only go to the Gateway, which reads and asks (browser-actions.ts).
test('task browser files: upload and download go to the Gateway only when files are on; select is a fill', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-browser-files-'));
  const files = join(dir, 'files');
  await mkdir(join(files, 'ย่อย'), { recursive: true });
  await writeFile(join(files, 'ใบสมัคร.pdf'), '%PDF-1.4');
  // A name the privacy gate hides from the AI: it is shown as a reference, and the reference still works.
  const personal = 'สำเนา 1101700230451.pdf';
  await writeFile(join(files, personal), '%PDF-1.4');
  await writeFile(join(files, 'ย่อย', 'ลึก.pdf'), '%PDF-1.4');
  const sent: Record<string, unknown>[] = [];
  let filesOn = false;
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: {
      filesDir: files,
      allowWeb: () => true,
      browserActions: () => true,
      browserFiles: () => filesOn,
      browserHost: async (params) => {
        sent.push(params);
        return { performed: true };
      },
    },
  });
  const controller = new AbortController();
  const host = await engine.harness.tools!({
    query: 'สมัครอบรม',
    sessionId: 'chat-1',
    team: 'cc',
    connection: {} as any,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    signal: controller.signal,
    search: async () => '',
    cancel() {},
    activity() {},
  });
  const run = (args: Record<string, unknown>, content?: string) =>
    host.execute(
      { tool: 'browser_control', input: 't1', args, ...(content !== undefined ? { content } : {}) },
      controller.signal,
    );
  try {
    await assert.rejects(
      run({ action: 'upload', snapshot: 's', ref: 'e1', files: ['ใบสมัคร.pdf'] }),
      /BROWSER_ACTION_UNSUPPORTED/,
    );
    await assert.rejects(run({ action: 'download', snapshot: 's', ref: 'e1' }), /BROWSER_ACTION_UNSUPPORTED/);
    // Choosing from a drop-down works whether or not files are on.
    await run({ action: 'select', snapshot: 's', ref: 'e2', value: 'การเงิน' });
    assert.deepEqual(sent.at(-1), {
      sessionId: 'chat-1',
      action: 'fill',
      tab: 't1',
      snapshot: 's',
      ref: 'e2',
      value: 'การเงิน',
    });

    filesOn = true;
    await run({
      action: 'upload',
      snapshot: 's',
      ref: 'e1',
      files: ['ใบสมัคร.pdf', workspaceFileReference(personal)],
    });
    assert.deepEqual(sent.at(-1), {
      sessionId: 'chat-1',
      action: 'upload',
      tab: 't1',
      snapshot: 's',
      ref: 'e1',
      files: ['ใบสมัคร.pdf', personal],
    });
    await run({ action: 'upload', snapshot: 's', ref: 'e1', file: 'ใบสมัคร.pdf' });
    assert.deepEqual(sent.at(-1)?.files, ['ใบสมัคร.pdf']);
    await assert.rejects(
      run({ action: 'upload', snapshot: 's', ref: 'e1', files: ['ย่อย/ลึก.pdf'] }),
      /FILE_NOT_FOUND/,
    );
    await assert.rejects(run({ action: 'upload', snapshot: 's', ref: 'e1', files: [] }), /INVALID_INPUT/);
    await assert.rejects(
      run({ action: 'upload', ref: 'e1', files: ['ใบสมัคร.pdf'] }),
      /INVALID_BROWSER_TARGET/,
    );
    await run({ action: 'download', snapshot: 's', ref: 'e5' });
    assert.deepEqual(sent.at(-1), {
      sessionId: 'chat-1',
      action: 'download',
      tab: 't1',
      snapshot: 's',
      ref: 'e5',
    });
    assert.equal(
      host.readOnly?.({ tool: 'browser_control', input: 't1', args: { action: 'upload' } }),
      false,
    );
    assert.equal(
      host.readOnly?.({ tool: 'browser_control', input: 't1', args: { action: 'download' } }),
      false,
    );
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the AI hears about files in the task browser only when they are on', () => {
  const privacy = (text: string) => ({ action: 'pass', redactedText: text });
  const off = workspaceInstructions('/nonexistent', privacy as any, { webEnabled: true, taskBrowser: true });
  const on = workspaceInstructions('/nonexistent', privacy as any, {
    webEnabled: true,
    taskBrowser: true,
    browserFiles: true,
  });
  assert.ok(!off.includes(TASK_BROWSER_FILE_INSTRUCTIONS));
  assert.ok(on.includes(TASK_BROWSER_FILE_INSTRUCTIONS));
  assert.match(off, /drop-down element lists its options/);
  const noBrowser = workspaceInstructions('/nonexistent', privacy as any, {
    webEnabled: true,
    browserFiles: true,
  });
  assert.ok(!noBrowser.includes(TASK_BROWSER_FILE_INSTRUCTIONS));
});
