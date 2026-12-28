// An agency's own Word form attached to a draft: the AI gets its outline without the filled example, and the Word
// export is laid into that form (the pinned Desktop's document-template.ts). Synthetic forms and people only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import JSZip from 'jszip';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { processDriver } from '../src/workspace/process-driver.ts';
import { workspacePaths } from '../src/workspace/storage.ts';
import { memoForm } from './support/memo-form.ts';

const DRAFT =
  '# บันทึกข้อความ\n\nส่วนงาน หน่วยงานสังเคราะห์\n\nที่ [รอยืนยัน: เลขหนังสือ] วันที่ [รอยืนยัน: วันที่]\n\nเรื่อง ขอใช้ห้องประชุม\n\nเรียน ผู้รับสังเคราะห์\n\nด้วยหน่วยงานสังเคราะห์ขอใช้ห้องประชุมใหญ่\n\n(ผู้เสนอสมมติ)';

/** A loopback provider that drafts DRAFT, or fails once when told to. */
async function provider() {
  const prompts: { system: string; user: string }[] = [];
  let fail = false;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const text = (role: string) =>
      JSON.parse(body)
        .messages.filter((m: any) => m.role === role)
        .map((m: any) => String(m.content))
        .join('\n');
    prompts.push({ system: text('system'), user: text('user') });
    if (fail) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end('{"error":{"message":"synthetic"}}');
    }
    const content = text('system').includes('<document_tool_contract>')
      ? `<document_draft>\n${DRAFT}\n</document_draft>\n<document_review>\nตรวจวันที่\n</document_review>`
      : 'คำตอบทดสอบ';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    prompts,
    failing: (on: boolean) => (fail = on),
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => new Promise((done) => server.close(done)),
  };
}

async function withForm(
  fn: (t: {
    manager: RuntimeManager;
    ai: Awaited<ReturnType<typeof provider>>;
    ws: string;
    files: string;
    sessionId: string;
    draft: (extra?: Record<string, unknown>) => ReturnType<RuntimeManager['ask']>;
  }) => Promise<void>,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-agency-form-'));
  const ai = await provider();
  const manager = new RuntimeManager({
    dataRoot,
    driver: processDriver(),
    grant: () => ({ baseUrl: ai.baseUrl, model: 'synthetic', token: 'synthetic-token-for-tests' }),
  });
  try {
    const { id: ws } = await manager.create('alice', { name: 'A' });
    const files = workspacePaths(dataRoot, 'alice', ws).filesDir;
    const { sessionId } = await manager.newConversation('alice', ws);
    await fn({
      manager,
      ai,
      ws,
      files,
      sessionId,
      draft: (extra = {}) =>
        manager.ask('alice', ws, {
          sessionId,
          text: 'ช่วยร่างบันทึกข้อความขอใช้ห้องประชุม\n\nไฟล์แนบ: แบบบันทึก.docx',
          documentTool: 'memo',
          ...extra,
        } as never),
    });
  } finally {
    await manager.shutdown();
    await ai.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

const parts = async (data: string) => {
  const zip = await JSZip.loadAsync(Buffer.from(data, 'base64'));
  return {
    body: (await zip.file('word/document.xml')!.async('string')).replace(/\u200b/g, ''),
    footer: await zip.file('word/footer1.xml')?.async('string'),
  };
};

test('a draft made with an attached form is exported into that form, with none of its example facts', async () => {
  await withForm(async ({ manager, ai, ws, files, sessionId, draft }) => {
    await writeFile(join(files, 'แบบบันทึก.docx'), await memoForm());
    const done = await draft({ documentForm: 'แบบบันทึก.docx' });
    assert.equal(done.status, 'review', String(done.code));

    const asked = ai.prompts.find((prompt) => prompt.system.includes('<document_tool_contract>'))!;
    assert.match(asked.system, /private native DOCX template/);
    assert.match(asked.user, /Agency DOCX selected for this task/);
    assert.match(asked.user, /Do not open the form file/);
    assert.doesNotMatch(JSON.stringify(ai.prompts), /FILLED EXAMPLE|EXAMPLE-0007/);

    assert.deepEqual((await manager.draft('alice', ws, sessionId)).form, {
      name: 'แบบบันทึก.docx',
      font: 'TH SarabunIT๙',
    });

    // The form was kept with the task: the export works after a restart and after the file itself is gone.
    await rm(join(files, 'แบบบันทึก.docx'));
    await manager.stop('alice', ws);
    assert.equal((await manager.draft('alice', ws, sessionId)).form?.name, 'แบบบันทึก.docx');
    const made = await manager.exportForm('alice', ws, {
      sessionId,
      text: DRAFT.replace('ห้องประชุมใหญ่', 'ห้องประชุมเล็ก'),
      thaiBreaks: true,
    });
    assert.equal(made.name, 'แบบบันทึก.docx');
    assert.equal(made.font, 'TH SarabunIT๙');
    assert.equal(made.draftPending, 2);
    const { body, footer } = await parts(made.data);
    assert.match(
      body.replace(/<[^>]+>/g, ''),
      /ขอใช้ห้องประชุมเล็ก/,
      'the text on screen is what is exported',
    );
    assert.match(body, /w:left="1777"/);
    assert.match(body, /w:firstLine="1418"/);
    assert.match(footer!, /แบบสังเคราะห์ ฉบับทดสอบ/);
    assert.doesNotMatch(body, /FILLED EXAMPLE|EXAMPLE-0007/);

    await assert.rejects(
      manager.exportForm('bob', ws, { sessionId, text: DRAFT, thaiBreaks: true }),
      /WORKSPACE_NOT_FOUND/,
    );
  });
});

test('a revision keeps the form, and so does asking again after a failed first draft', async () => {
  await withForm(async ({ manager, ai, ws, files, sessionId, draft }) => {
    await writeFile(join(files, 'แบบบันทึก.docx'), await memoForm());
    ai.failing(true);
    const failed = await draft({ documentForm: 'แบบบันทึก.docx' }).catch((error: Error) => error);
    assert.ok(failed instanceof Error || failed.status !== 'review');
    ai.failing(false);
    ai.prompts.length = 0;
    // The web's "ลองอีกครั้ง" sends the request again without the attachment.
    assert.equal((await draft()).status, 'review');
    assert.match(ai.prompts.map((prompt) => prompt.user).join('\n'), /Agency DOCX selected for this task/);
    assert.equal((await manager.draft('alice', ws, sessionId)).form?.name, 'แบบบันทึก.docx');
    assert.equal((await draft({ text: 'แก้ไขร่างเดิมให้กระชับ' })).status, 'review');
    assert.equal((await manager.draft('alice', ws, sessionId)).form?.font, 'TH SarabunIT๙');
    // Another kind of document in the same chat is not laid into the memo's form.
    assert.equal(
      (
        await draft({
          text: 'ช่วยร่างประกาศฉบับใหม่',
          documentTool: 'other',
          documentVariant: 'announcement',
        })
      ).status,
      'review',
    );
    assert.equal((await manager.draft('alice', ws, sessionId)).form, undefined);
    // Going back to the first memo brings its form back.
    const memo = (await manager.messages('alice', ws, sessionId)).find((m) => m.documentTool === 'memo')!;
    const { revision } = await manager.draft('alice', ws, sessionId);
    const saved = await manager.saveDraft('alice', ws, {
      sessionId,
      text: DRAFT,
      revision,
      sourceIndex: memo.index,
    });
    assert.equal(saved.documentTool, 'memo');
    assert.equal(saved.form?.name, 'แบบบันทึก.docx');
  });
});

test('a form that cannot be filled still gives a draft, and the reason is kept for the export panel', async () => {
  await withForm(async ({ manager, ws, files, sessionId, draft }) => {
    await writeFile(join(files, 'อื่น.docx'), await memoForm('ใบสมัครสมาชิก'));
    assert.equal((await draft({ documentForm: 'อื่น.docx' })).status, 'review');
    assert.deepEqual((await manager.draft('alice', ws, sessionId)).form, {
      name: 'อื่น.docx',
      problem: 'DOCUMENT_TEMPLATE_MISMATCH',
    });
    await assert.rejects(
      manager.exportForm('alice', ws, { sessionId, text: DRAFT, thaiBreaks: false }),
      /DOCUMENT_TEMPLATE_NOT_FOUND/,
    );
  });
});

test('only a Word file of this Workspace can be the form, and pictures in the draft are refused', async () => {
  await withForm(async ({ manager, ws, files, sessionId, draft }) => {
    const form = await memoForm();
    await writeFile(join(files, 'แบบบันทึก.docx'), form);
    await symlink(join(files, 'แบบบันทึก.docx'), join(files, 'ลิงก์.docx'));
    for (const documentForm of ['../แบบ.docx', 'a/b.docx', '.ซ่อน.docx', 'แบบ.pdf', ''])
      await assert.rejects(draft({ documentForm }), /INVALID_INPUT/, documentForm);
    for (const documentForm of ['ไม่มี.docx', 'ลิงก์.docx'])
      await assert.rejects(draft({ documentForm }), /FILE_NOT_FOUND/, documentForm);
    await assert.rejects(draft({ documentForm: 'แบบบันทึก.docx', documentTool: undefined }), /INVALID_INPUT/);

    assert.equal((await draft({ documentForm: 'แบบบันทึก.docx' })).status, 'review');
    const document = {
      type: 'doc',
      content: [
        { type: 'title', content: [{ type: 'text', text: 'บันทึกข้อความ' }] },
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: 'เนื้อหา' }] },
      ],
    };
    await assert.rejects(
      manager.exportForm('alice', ws, { sessionId, text: 'x', document, thaiBreaks: true }),
      /DOCUMENT_TEMPLATE_UNSUPPORTED_ELEMENT/,
    );
  });
});

test('the copy of a form goes away with its conversation', async () => {
  await withForm(async ({ manager, ws, files, sessionId, draft }) => {
    await writeFile(join(files, 'แบบบันทึก.docx'), await memoForm());
    await draft({ documentForm: 'แบบบันทึก.docx' });
    const copies = async () => {
      await manager.stop('alice', ws);
      const db = new DatabaseSync(join(dirname(files), 'workspace.sqlite'), { readOnly: true });
      try {
        return db.prepare("SELECT count(*) AS n FROM records WHERE kind='document-template'").get()!.n;
      } finally {
        db.close();
      }
    };
    assert.equal(await copies(), 1);
    await manager.deleteConversation('alice', ws, sessionId);
    assert.equal(await copies(), 0);
  });
});
