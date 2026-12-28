// An invitation letter keeps its QR links and its register of recipients with the task, as on Desktop: the AI is told
// only how many letters there are, and the answers are recorded on the register later. Synthetic people only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { InvitationRecipient } from '../../harness/desktop/src/invitation.ts';
import { withDrafting } from './support/drafting.ts';

const DRAFT =
  'ที่ [รอยืนยัน: เลขหนังสือ]\n\nหน่วยงานสังเคราะห์\n\n๒๐ มกราคม ๒๕๗๐\n\nเรื่อง ขอเชิญร่วมงานสังเคราะห์\n\nเรียน ผู้รับ\n\nด้วยหน่วยงานสังเคราะห์จัดงานในวันที่ ๓๐ มกราคม ๒๕๗๐\n\nขอแสดงความนับถือ\n\n(ผู้ลงนามสมมติ)\n\nผู้ประสานงาน คุณเอ';
const row = (recipient: string, extra: Partial<InvitationRecipient> = {}): InvitationRecipient => ({
  number: 'ศธ 0000/1',
  recipient,
  position: 'หน่วยงานสังเคราะห์',
  seats: 2,
  status: 'pending',
  confirmedSeats: 0,
  attendees: '',
  ...extra,
});
const INVITATION = {
  rsvpUrl: 'https://example.org/rsvp?code=0007',
  venueUrl: 'https://example.org/map',
  recipients: [row('ผู้รับสังเคราะห์หนึ่ง'), row('ผู้รับสังเคราะห์สอง')],
};
const withInvitation = (fn: Parameters<typeof withDrafting>[1]) =>
  withDrafting(
    {
      answer: DRAFT,
      ask: { text: 'ช่วยร่างหนังสือเชิญ', documentTool: 'letter', documentVariant: 'invitation' },
    },
    fn,
  );

test('an invitation keeps its QR links and register with the task, and the AI never reads them', async () => {
  await withInvitation(async ({ manager, ai, ws, sessionId, draft }) => {
    assert.equal((await draft({ documentInvitation: INVITATION })).status, 'review');
    assert.deepEqual((await manager.draft('alice', ws, sessionId)).invitation, INVITATION);
    assert.doesNotMatch(JSON.stringify(ai.prompts), /ผู้รับสังเคราะห์|example\.org/);
    // The register's own checks reach the review notes, as on Desktop.
    const answer = (await manager.messages('alice', ws, sessionId)).at(-1)!;
    assert.match(answer.text, /ทะเบียนหนังสือเชิญ: หนังสือ 2 ฉบับ/);
    // Kept across a restart of the Workspace.
    await manager.stop('alice', ws);
    assert.deepEqual((await manager.draft('alice', ws, sessionId)).invitation, INVITATION);
  });
});

test('answers are recorded on the register without touching the draft, and only by its owner', async () => {
  await withInvitation(async ({ manager, ws, sessionId, draft }) => {
    await draft({ documentInvitation: INVITATION });
    const before = await manager.draft('alice', ws, sessionId);
    const answered = {
      ...INVITATION,
      recipients: [
        row('ผู้รับสังเคราะห์หนึ่ง', { status: 'confirmed', confirmedSeats: 2, attendees: 'ผู้แทน 2 คน' }),
        INVITATION.recipients[1],
      ],
    };
    const saved = await manager.saveInvitation('alice', ws, { sessionId, invitation: answered });
    assert.deepEqual(saved, { ...before, invitation: answered });
    await assert.rejects(
      manager.saveInvitation('bob', ws, { sessionId, invitation: answered }),
      /WORKSPACE_NOT_FOUND/,
    );
    for (const invitation of [
      { ...INVITATION, rsvpUrl: 'javascript:alert(1)' },
      { ...INVITATION, recipients: [row('ก', { seats: 501 })] },
      { ...INVITATION, extra: 1 },
      undefined,
    ])
      await assert.rejects(
        manager.saveInvitation('alice', ws, { sessionId, invitation } as never),
        /INVALID_INPUT/,
      );

    // Revising the letter, or saving an earlier version of it, keeps the answers received so far.
    assert.equal((await draft({ text: 'แก้ไขร่างเดิมให้กระชับ' })).status, 'review');
    assert.deepEqual((await manager.draft('alice', ws, sessionId)).invitation, answered);
    const first = (await manager.messages('alice', ws, sessionId)).find((m) => m.draftSummary)!;
    const { revision } = await manager.draft('alice', ws, sessionId);
    const older = await manager.saveDraft('alice', ws, {
      sessionId,
      text: DRAFT,
      revision,
      sourceIndex: first.index,
    });
    assert.deepEqual(older.invitation, answered);
  });
});

test('a first draft that failed keeps the register for the next try; a new letter starts empty', async () => {
  await withInvitation(async ({ manager, ai, ws, sessionId, draft }) => {
    ai.failing(true);
    await draft({ documentInvitation: INVITATION }).catch(() => undefined);
    ai.failing(false);
    assert.equal((await draft()).status, 'review');
    assert.deepEqual((await manager.draft('alice', ws, sessionId)).invitation, INVITATION);
    assert.equal((await draft({ text: 'ช่วยร่างหนังสือเชิญเรื่องใหม่' })).status, 'review');
    assert.deepEqual((await manager.draft('alice', ws, sessionId)).invitation, { rsvpUrl: '', venueUrl: '' });
  });
});

test('only an invitation letter can carry a register', async () => {
  await withInvitation(async ({ manager, ws, sessionId, draft }) => {
    await assert.rejects(
      draft({ documentInvitation: INVITATION, documentVariant: 'external' }),
      /INVALID_INPUT/,
    );
    await assert.rejects(
      draft({ documentInvitation: { ...INVITATION, venueUrl: 'file:///etc/passwd' } }),
      /INVALID_INPUT/,
    );
    assert.equal((await draft({ documentVariant: 'external' })).status, 'review');
    assert.equal((await manager.draft('alice', ws, sessionId)).invitation, undefined);
    await assert.rejects(
      manager.saveInvitation('alice', ws, { sessionId, invitation: INVITATION }),
      /INVALID_INPUT/,
    );
  });
});
