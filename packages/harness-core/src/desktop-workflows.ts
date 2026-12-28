import {
  DOCUMENT_TOOLS,
  documentRequest,
  documentTool,
  fieldExample,
  type DocumentAttachmentRole,
  type DocumentField,
} from '../vendor/desktop/document-tools.ts';
import {
  resolveInvitation,
  type InvitationPresentation,
  type InvitationRecipient,
} from '../vendor/desktop/invitation.ts';
export { DOCUMENT_TOOLS, fieldExample };
export type { DocumentAttachmentRole, DocumentField };
export type PreparedWork = {
  title: string;
  draft: string;
  message: string;
  skillKey?: string;
  /** The Desktop document tool this conversation drafts with. */
  documentTool?: string;
  /** The form's kind for that tool, sent with the first draft as Desktop does. */
  documentVariant?: string;
  /** An invitation letter's QR links and recipients: kept with the task and never part of `message`. */
  documentInvitation?: InvitationPresentation;
};

// An invitation's RSVP and map links become QR codes, so the form asks for them beside their preview, not here.
const QR_LINK_FIELDS = new Set(['rsvpUrl', 'venueUrl']);
/** The fields a form shows for its kind: an invitation's own fields appear only for หนังสือเชิญ, as on Desktop. */
export const formFields = (id: string, variant: string): DocumentField[] =>
  (documentTool(id)?.fields ?? []).filter(
    (f) => (!f.invitationOnly || (id === 'letter' && variant === 'invitation')) && !QR_LINK_FIELDS.has(f.key),
  );

/** Form input stays local until the employee prepares a conversation, then reviews AI consent. */
export function prepareDocument(
  id: string,
  values: Record<string, string>,
  variant: string,
  /** What an attached file is to this task: its source (ต้นเรื่อง) or an agency form used for structure only. */
  attachmentRole: DocumentAttachmentRole = 'source',
  recipients?: InvitationRecipient[],
): PreparedWork {
  const tool = documentTool(id);
  if (!tool) throw new Error('INVALID_DOCUMENT_TOOL');
  if (!tool.variants.some((v) => v.id === variant)) throw new Error('INVALID_DOCUMENT_VARIANT');
  const request = documentRequest(id, values, variant, attachmentRole, recipients);
  const message = `${request.text}\nแม่แบบทำงานที่ต้องการ หากมีในบริบท: ${tool.template}\n\nใช้เฉพาะแม่แบบและแหล่งข้อมูลที่มีในบริบทจริง หากยังไม่ได้แนบให้แจ้งว่าขาด ห้ามอ้างว่าโหลดไฟล์จากเครื่องหรือส่งเอกสารแล้ว\n\n${request.sourceText}`;
  if (message.length > 20000) throw new Error('DOCUMENT_TOO_LARGE');
  const draft =
    `# ${tool.title.replace(/^ร่าง/, '')}\n\n` +
    formFields(id, variant)
      .map((f) => `## ${f.label}\n${values[f.key]?.trim() || `[รอยืนยัน: ${f.label}]`}`)
      .join('\n\n');
  return {
    title: tool.title,
    draft,
    message,
    skillKey: tool.skill,
    documentTool: tool.id,
    documentVariant: variant,
    ...(id === 'letter' && variant === 'invitation'
      ? {
          documentInvitation: resolveInvitation({
            rsvpUrl: values.rsvpUrl ?? '',
            venueUrl: values.venueUrl ?? '',
            ...(recipients?.length ? { recipients } : {}),
          }),
        }
      : {}),
  };
}

/** A literal ILIKE pattern; punctuation never becomes PostgREST filter syntax. */
export function literalSearch(value: string) {
  const query = value.trim();
  if (!query || query.length > 100) throw new Error('INVALID_REQUEST');
  return '%' + query.replace(/[\\%_]/g, '\\$&') + '%';
}
