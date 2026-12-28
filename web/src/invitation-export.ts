import QRCode from 'qrcode';
import { documentMarkdown, draftReviewItems, type DraftNode } from '../../harness/desktop/src/draft.ts';
import {
  invitationForRecipient,
  invitationUrl,
  type InvitationPresentation,
  type InvitationRecipient,
} from '../../packages/harness-core/vendor/desktop/invitation.ts';
import type { InvitationQr } from '../../packages/harness-core/vendor/desktop/document-export.ts';

/** The QR codes at the foot of an invitation letter, as Desktop draws them (electron/invitation-qr.ts). */
export async function invitationQrs(links: InvitationPresentation): Promise<InvitationQr[]> {
  const qrs: InvitationQr[] = [];
  for (const [key, label] of [
    ['rsvpUrl', 'ตอบรับเข้าร่วมงาน'],
    ['venueUrl', 'แผนที่สถานที่จัดงาน'],
  ] as const) {
    const url = invitationUrl(links[key]);
    if (!url) continue;
    const data = await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 4, width: 512 });
    qrs.push({
      label,
      bytes: Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), (c) => c.charCodeAt(0)),
    });
  }
  return qrs;
}

const named = (r: InvitationRecipient) => Boolean(r.recipient.trim() || r.position.trim() || r.number.trim());
export function registerRows(invitation: InvitationPresentation) {
  const rows = invitation.recipients ?? [];
  return { recipients: rows.filter(named), skipped: rows.flatMap((r, i) => (named(r) ? [] : [i + 1])) };
}
// Only the export gets placeholders. The saved register retains the employee's actual values.
function addressedRow(row: InvitationRecipient): InvitationRecipient {
  return {
    ...row,
    number: row.number.trim() || '[รอยืนยัน: เลขหนังสือ]',
    recipient:
      row.recipient
        .trim()
        .replace(/^เรียน(?:\s+|$)/, '')
        .trim() || (row.position.trim() ? '' : '[รอยืนยัน: ผู้รับ]'),
  };
}

type Letter = { title: string; invitation: InvitationPresentation };
/** One letter per named recipient, each with its own file title; a set without recipients is one letter. */
export function invitationLetters(invitation: InvitationPresentation, title: string): Letter[] {
  const { rsvpUrl, venueUrl } = invitation;
  const { recipients: named } = registerRows(invitation);
  if (!invitation.recipients?.length) return [{ title, invitation: { rsvpUrl, venueUrl } }];
  return named.map((recipient) => ({
    title:
      named.length > 1
        ? [title, recipient.number, recipient.recipient || recipient.position].filter(Boolean).join('-')
        : title,
    invitation: { rsvpUrl, venueUrl, recipients: [addressedRow(recipient)] },
  }));
}

const addressed = (document: DraftNode, recipient?: InvitationRecipient) =>
  documentMarkdown(recipient ? invitationForRecipient(document, recipient) : document);
/** What each letter still has to confirm, once the register has filled in its number and addressee. */
export const letterBlanks = (letters: Letter[], document: DraftNode) =>
  letters.map((letter) => draftReviewItems(addressed(document, letter.invitation.recipients?.[0])));

/** The text to check before sending: the letter with the most left to fill, or the draft where nothing is listed. */
export function openLetter(
  draft: string,
  document: DraftNode,
  invitation: InvitationPresentation | undefined,
) {
  // Letters differ only in what their row leaves empty, so one letter stands for each such kind of row.
  const kinds = new Map(
    (invitation ? registerRows(invitation).recipients : []).map((r) => [
      `${Boolean(r.number.trim())} ${Boolean(r.recipient.trim() || r.position.trim())}`,
      addressedRow(r),
    ]),
  );
  const letters = [...kinds.values()].map((r) => addressed(document, r));
  const open = (text: string) => draftReviewItems(text).reduce((sum, item) => sum + item.count, 0);
  return letters.length ? letters.reduce((a, b) => (open(b) > open(a) ? b : a)) : draft;
}

const BODY = /<body>([\s\S]*)<\/body>/;
/** Several letters as one printed document, each starting on its own page. */
export function joinLetters(pages: string[]) {
  const [first, ...rest] = pages;
  const more = rest
    .map((page) => `<div style="break-before:page">${BODY.exec(page)?.[1] ?? ''}</div>`)
    .join('');
  return more ? first.replace(/<\/body>/, () => more + '</body>') : first;
}
