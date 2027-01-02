import { useMemo, useState, type ReactNode } from 'react';
import { Download, SlidersHorizontal } from './icons.tsx';
import { saveBlob } from './host.ts';
import type { FormExport } from './gateway.ts';
import { AGENCY_FORM_PROBLEMS } from '../../packages/harness-core/src/index.ts';
import type { Conversation } from '../../packages/harness-core/src/contracts.ts';
import {
  documentMarkdown,
  draftNoticeDocument,
  draftNoticeHeader,
  draftReviewItems,
  markdownDocument,
  type DraftNode,
} from '../../harness/desktop/src/draft.ts';
import { draftImages, type DraftImageLoader } from './draft-images.ts';
import {
  DOCUMENT_FONTS,
  probeDocumentFont,
  resolveDocumentLayout,
} from '../../packages/harness-core/vendor/desktop/document-layout.ts';
import {
  resolvePresentation,
  type DocumentPresentation,
} from '../../packages/harness-core/vendor/desktop/document-presentation.ts';
import type { InvitationPresentation } from '../../packages/harness-core/vendor/desktop/invitation.ts';
import {
  invitationLetters,
  registerRows,
  invitationQrs,
  joinLetters,
  letterBlanks,
  openLetter,
} from './invitation-export.ts';
import { InvitationSet } from './InvitationSet.tsx';
import type { FormAnswers } from './form-answers.ts';
import type { FontEmbedding } from '../../packages/harness-core/vendor/desktop/document-fonts.ts';
import type { DocumentToolId } from '../../packages/harness-core/vendor/desktop/document-tools.ts';

// The same pinned TH Sarabun files Desktop bundles, served by this site; the exporter checks their hashes.
const FONT_FILES = /^[a-z0-9-]+\.(?:ttf|json)$/i;
async function fontFile(file: string) {
  if (!FONT_FILES.test(file)) throw new Error('DOCUMENT_FONT_UNAVAILABLE');
  const response = await fetch('/document-fonts/' + file);
  if (!response.ok) throw new Error('DOCUMENT_FONT_UNAVAILABLE');
  return new Uint8Array(await response.arrayBuffer());
}
const FACES: [string, string][] = [
  ['TH Sarabun New', 'sarabun-new'],
  ['TH SarabunPSK', 'sarabun-psk'],
];
/** Installed copies first; otherwise the bundled files, so the page and PDF look the same on every device. */
export const fontFaces = () =>
  FACES.flatMap(([family, file]) =>
    (
      [
        ['regular', 400, 'normal'],
        ['bold', 700, 'normal'],
        ['italic', 400, 'italic'],
        ['boldItalic', 700, 'italic'],
      ] as const
    ).map(
      ([face, weight, style]) =>
        `@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};src:local("${family}${
          face === 'regular' ? '' : face === 'bold' ? ' Bold' : face === 'italic' ? ' Italic' : ' Bold Italic'
        }"),url("${location.origin}/document-fonts/${file}-${face}.ttf")}`,
    ),
  ).join('');
/** Desktop's print standard for หนังสือเชิญ, whatever the export settings say. */
const INVITATION_PRINT = resolveDocumentLayout('letter', 'TH SarabunPSK', 'auto');
export type ExportChoice = { font: string; garuda: 'auto' | 'none' };
export const layoutOptions = (documentTool: DocumentToolId | undefined, choice: ExportChoice) => ({
  documentTool,
  ...(choice.font !== 'auto' ? { font: choice.font } : {}),
  garuda: choice.garuda,
});
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const fileName = (title: string, extension: string) =>
  (title
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .trim()
    .slice(0, 120) || 'ร่างเอกสาร') +
  '.' +
  extension;

/** Print the page HTML; the browser's print dialog saves it as PDF with the A4 margins. */
function printHtml(html: string, title: string) {
  return new Promise<void>((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
    // Printing needs modals. The frame remains script-free.
    frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
    frame.srcdoc = html;
    frame.onload = async () => {
      const view = frame.contentWindow;
      if (!view) return reject(new Error('PRINT_UNAVAILABLE'));
      try {
        view.document.title = title;
        await view.document.fonts.ready;
        const previous = document.title;
        document.title = title;
        view.focus();
        view.print();
        document.title = previous;
        resolve();
      } catch (error) {
        reject(error);
      } finally {
        setTimeout(() => frame.remove(), 60000);
      }
    };
    document.body.append(frame);
  });
}

type ExportInfo = {
  format: 'docx' | 'pdf';
  font: string;
  garudaHeightCm?: number;
  documentTool?: string;
  fontEmbedding?: FontEmbedding;
  fieldsNeedUpdate?: boolean;
  fontStatus?: 'available' | 'missing' | 'unknown';
  draftPending?: number;
  /** The agency form the Word file was laid into. */
  formName?: string;
  formRevision?: FormExport['revision'];
  /** An invitation set: how many letters were made. */
  letters?: number;
};
/** As Desktop words it: the form's number against the MIS document register. */
const revisionText = (check: NonNullable<FormExport['revision']>) =>
  check.status === 'outdated'
    ? `แบบฟอร์ม ${check.form} ที่แนบเป็น ${check.used} ทะเบียน MIS เป็น ${check.current} (บังคับใช้ ${check.effective}) ใช้ฉบับล่าสุดจาก MIS`
    : check.status === 'cancelled'
      ? `แบบฟอร์ม ${check.form} ยกเลิกแล้วในทะเบียน MIS`
      : `ไม่พบ ${check.form} ในทะเบียน MIS ตรวจใน MIS ก่อนใช้`;

/** The same "ร่าง" list as the Word file's last page, at the end of a Markdown file. */
const markdownNotice = (items: ReturnType<typeof draftReviewItems>) =>
  documentMarkdown(draftNoticeDocument({ type: 'doc', content: [] }, items, false));
const SETTINGS_KEY = 'step.exportSettings';
const settingsOpen = () => {
  try {
    return localStorage.getItem(SETTINGS_KEY) === 'open';
  } catch {
    return false;
  }
};

/** Desktop's export settings, file choice and the honest result of what the file contains. */
export function DraftExport({
  missing = [],
  unresolvedImages = false,
  draft,
  richDocument,
  loadImage,
  title,
  documentTool,
  form,
  exportForm,
  choice,
  onChoice,
  presentation,
  onPresentation,
  saveInvitation,
  readFormAnswers,
  leading,
  onError,
  writing = false,
}: {
  draft: string;
  richDocument?: DraftNode;
  missing?: string[];
  unresolvedImages?: boolean;
  loadImage?: DraftImageLoader;
  title: string;
  documentTool?: DocumentToolId;
  /** The agency's Word form attached to this draft, and the Workspace that lays the draft into it. */
  form?: Conversation['draft_form'];
  exportForm?: (input: { text: string; document?: DraftNode; thaiBreaks: boolean }) => Promise<FormExport>;
  choice: ExportChoice;
  onChoice: (choice: ExportChoice) => void;
  presentation: DocumentPresentation;
  onPresentation: (value: DocumentPresentation) => void;
  /** Keeps the invitation's recipients, answers and QR links with the task. */
  saveInvitation?: (value: InvitationPresentation) => Promise<void>;
  readFormAnswers: (link: string) => Promise<FormAnswers>;
  leading: ReactNode;
  onError: (error: unknown) => void;
  /** The AI is still writing this draft: nothing is exported until it finishes or is stopped. */
  writing?: boolean;
}) {
  const [format, setFormat] = useState<'docx' | 'pdf' | 'md'>('docx'),
    [open, setOpen] = useState(settingsOpen),
    [busy, setBusy] = useState(false),
    [info, setInfo] = useState<ExportInfo | null>(null),
    [standard, setStandard] = useState(false),
    [making, setMaking] = useState('');
  const canUseForm = Boolean(form?.font && exportForm);
  const { invitation } = presentation;
  const register = invitation?.recipients?.length && format !== 'md' ? registerRows(invitation) : undefined;
  const emptyRegister = register?.recipients.length === 0;
  const intoForm = canUseForm && !standard && format === 'docx';
  const layout = resolveDocumentLayout(documentTool);
  // Blanks still in the draft travel with the file, as on Desktop: a "ร่าง" header and a last page that lists them.
  // Word and PDF letters have the register's number and addressee filled in; Markdown is the draft itself.
  const checked = useMemo(
    () =>
      invitation && format !== 'md'
        ? openLetter(draft, richDocument ?? markdownDocument(draft), invitation)
        : draft,
    [draft, richDocument, invitation, format],
  );
  const pending = draftReviewItems(checked);
  const pendingCount = pending.reduce((sum, item) => sum + item.count, 0);
  const update = (change: Partial<DocumentPresentation>) =>
    onPresentation(resolvePresentation({ ...presentation, ...change }));
  const choose = (change: Partial<ExportChoice>) => {
    onChoice({ ...choice, ...change });
    setInfo(null);
  };
  const run = async () => {
    if (busy || writing || emptyRegister || !draft.trim() || (unresolvedImages && format !== 'md')) return;
    setBusy(true);
    try {
      if (format === 'md') {
        const text = pending.length ? draft.trimEnd() + '\n\n' + markdownNotice(pending) : draft;
        saveBlob(new Blob([text], { type: 'text/markdown;charset=utf-8' }), fileName(title, 'md'));
        return;
      }
      if (intoForm) {
        const made = await exportForm!({
          text: draft,
          document: richDocument,
          thaiBreaks: presentation.thaiBreaks,
        });
        let bytes = Uint8Array.from(atob(made.data), (c) => c.charCodeAt(0));
        let fontEmbedding: FontEmbedding | undefined;
        if (presentation.embedFonts) {
          const { embedDocumentFonts } =
            await import('../../packages/harness-core/vendor/desktop/document-fonts.ts');
          const embedded = await embedDocumentFonts(bytes, fontFile);
          bytes = new Uint8Array(embedded.bytes);
          fontEmbedding = embedded.embedding;
        }
        saveBlob(new Blob([bytes], { type: DOCX }), fileName(title, 'docx'));
        setInfo({
          format,
          font: made.font,
          formName: made.name,
          formRevision: made.revision,
          fontEmbedding,
          fontStatus: fontEmbedding?.status === 'embedded' ? 'available' : probeDocumentFont(made.font),
          ...(made.draftPending ? { draftPending: made.draftPending } : {}),
        });
        return;
      }
      const imageSource =
        richDocument ?? (draft.includes('step-asset:') ? markdownDocument(draft) : undefined);
      const [{ exportDocx, exportPdfHtml }, images] = await Promise.all([
        import('../../packages/harness-core/vendor/desktop/document-export.ts'),
        draftImages(imageSource, loadImage),
      ]);
      const source = richDocument ?? markdownDocument(draft);
      const letters = invitation ? invitationLetters(invitation, title) : undefined;
      const blanks = letters && letterBlanks(letters, source);
      const qrs = invitation && (await invitationQrs(invitation));
      // The file of the whole draft, or of one letter of the set with its own blanks listed.
      const rich = (letter?: number) => {
        const open = letter === undefined ? pending : blanks![letter];
        const kept =
          letter === undefined ? presentation : { ...presentation, invitation: letters![letter].invitation };
        return {
          ...layoutOptions(documentTool, choice),
          document: open.length ? draftNoticeDocument(source, open) : richDocument,
          images,
          qrs,
          presentation:
            open.length && format === 'docx' && !kept.headerText
              ? { ...kept, headerText: draftNoticeHeader(open) }
              : kept,
        };
      };
      if (format === 'pdf') {
        const used = invitation
          ? INVITATION_PRINT
          : resolveDocumentLayout(
              documentTool,
              choice.font === 'auto' ? undefined : choice.font,
              choice.garuda,
            );
        const page = (letter?: number) => exportPdfHtml(draft, { ...rich(letter), fontFaces: fontFaces() });
        await printHtml(
          letters ? joinLetters(letters.map((_, letter) => page(letter))) : page(),
          fileName(title, 'pdf').replace(/\.pdf$/, ''),
        );
        setInfo({
          format,
          font: used.font,
          garudaHeightCm: used.garudaHeightCm,
          ...(letters && letters.length > 1 ? { letters: letters.length } : {}),
          documentTool,
          fontStatus: 'available',
          ...(pendingCount ? { draftPending: pendingCount } : {}),
        });
        return;
      }
      const word = (letter?: number) => exportDocx(draft, { ...rich(letter), fonts: fontFile });
      let output: Awaited<ReturnType<typeof word>>;
      if (letters && letters.length > 1) {
        // One Word file per recipient, in the register's order, so each can be sent on its own.
        const zip = new (await import('jszip')).default();
        for (const [index, letter] of letters.entries()) {
          setMaking(`กำลังทำฉบับที่ ${index + 1}/${letters.length}`);
          output = await word(index);
          const order = String(index + 1).padStart(String(letters.length).length, '0');
          zip.file(`${order}-${fileName(letter.title, 'docx')}`, output.bytes);
        }
        saveBlob(await zip.generateAsync({ type: 'blob' }), fileName(title, 'zip'));
      } else {
        output = await word(letters && 0);
        saveBlob(new Blob([output.bytes as BlobPart], { type: DOCX }), fileName(title, 'docx'));
      }
      setInfo({
        format,
        font: output!.layout.font,
        ...(letters && letters.length > 1 ? { letters: letters.length } : {}),
        garudaHeightCm: output!.layout.garudaHeightCm,
        documentTool,
        fontEmbedding: output!.fontEmbedding,
        fieldsNeedUpdate: output!.fieldsNeedUpdate,
        fontStatus:
          output!.fontEmbedding.status === 'embedded' ? 'available' : probeDocumentFont(output!.layout.font),
        ...(pendingCount ? { draftPending: pendingCount } : {}),
      });
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
      setMaking('');
    }
  };
  // An invitation follows one print standard and an agency form its own; neither takes these choices.
  const fixedLayout = intoForm || Boolean(invitation);
  const settings = format !== 'md' && !(invitation && format === 'pdf');
  const thaiBreaks = (
    <label className="checkbox-row">
      <input
        type="checkbox"
        checked={presentation.thaiBreaks}
        onChange={(e) => update({ thaiBreaks: e.target.checked })}
      />
      ช่วยตัดคำไทยใน Word
    </label>
  );
  const embedFonts = (
    <label className="checkbox-row">
      <input
        type="checkbox"
        checked={presentation.embedFonts}
        onChange={(e) => update({ embedFonts: e.target.checked })}
      />
      ฝังฟอนต์เพื่อเปิดและแก้ไขบนเครื่องอื่น
    </label>
  );
  return (
    <>
      {open && settings && (
        <div className="export-settings" id="export-settings">
          {format === 'docx' && fixedLayout && (
            <fieldset className="document-presentation" disabled={busy}>
              <legend>รูปแบบ DOCX</legend>
              {thaiBreaks}
              {embedFonts}
            </fieldset>
          )}
          {format === 'docx' && !fixedLayout && (
            <fieldset className="document-presentation" disabled={busy}>
              <legend>รูปแบบ DOCX</legend>
              <label>
                การจัดหน้า
                <select
                  aria-label="การจัดหน้า"
                  value={presentation.preset}
                  onChange={(e) => update({ preset: e.target.value as DocumentPresentation['preset'] })}
                >
                  <option value="saraban">ราชการ (สารบรรณ)</option>
                  <option value="report">รายงานทั่วไป</option>
                  <option value="book">บทความ / หนังสือ</option>
                </select>
              </label>
              {thaiBreaks}
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={presentation.toc}
                  onChange={(e) => update({ toc: e.target.checked })}
                />
                สารบัญจากหัวข้อระดับ 1–3
              </label>
              <label>
                ข้อความหัวกระดาษ
                <input
                  maxLength={500}
                  value={presentation.headerText}
                  placeholder="เช่น อุทยานวิทยาศาสตร์และเทคโนโลยี มช. (เว้นไว้ได้)"
                  onChange={(e) => update({ headerText: e.target.value })}
                />
              </label>
              <label>
                ข้อความท้ายกระดาษ
                <input
                  maxLength={500}
                  value={presentation.footerText}
                  placeholder="เช่น เอกสารร่างเพื่อพิจารณา (เว้นไว้ได้)"
                  onChange={(e) => update({ footerText: e.target.value })}
                />
              </label>
              <label>
                รูปแบบเลขหน้า
                <select
                  aria-label="รูปแบบเลขหน้า"
                  value={presentation.pageNumber}
                  onChange={(e) =>
                    update({ pageNumber: e.target.value as DocumentPresentation['pageNumber'] })
                  }
                >
                  <option value="none">ไม่ใส่เลขหน้า</option>
                  <option value="saraban">- ๒ - หัวกระดาษ ตั้งแต่หน้า ๒</option>
                  <option value="thai">หน้า ๑</option>
                  <option value="arabic-total">1 / 10</option>
                </select>
              </label>
              <label>
                ตำแหน่งเลขหน้า
                <select
                  aria-label="ตำแหน่งเลขหน้า"
                  disabled={presentation.pageNumber === 'none' || presentation.pageNumber === 'saraban'}
                  value={presentation.pageNumberPosition}
                  onChange={(e) =>
                    update({
                      pageNumberPosition: e.target.value as DocumentPresentation['pageNumberPosition'],
                    })
                  }
                >
                  <option value="footer-center">ท้ายกระดาษ ตรงกลาง</option>
                  <option value="footer-right">ท้ายกระดาษ ด้านขวา</option>
                  <option value="header-right">หัวกระดาษ ด้านขวา</option>
                </select>
              </label>
              {(presentation.toc || presentation.pageNumber !== 'none') && (
                <p className="muted">
                  หากสารบัญหรือเลขหน้ายังไม่ปรับ ให้เปิดใน Word แล้วเลือก Update Field (อัปเดตเขตข้อมูล)
                </p>
              )}
              {embedFonts}
            </fieldset>
          )}
          {!fixedLayout && (
            <label className="document-export-font">
              {format === 'docx' ? 'ฟอนต์ DOCX' : 'ฟอนต์ PDF'}
              <select
                aria-label={format === 'docx' ? 'ฟอนต์ DOCX' : 'ฟอนต์ PDF'}
                value={choice.font}
                onChange={(e) => choose({ font: e.target.value })}
              >
                <option value="auto">ตามแม่แบบร่าง ({layout.font})</option>
                {DOCUMENT_FONTS.map((font) => (
                  <option key={font} value={font}>
                    {font}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!fixedLayout && ['memo', 'letter'].includes(documentTool || '') && (
            <label className="document-export-font">
              ตราครุฑ
              <select
                aria-label="ตราครุฑ"
                value={choice.garuda}
                onChange={(e) => choose({ garuda: e.target.value as ExportChoice['garuda'] })}
              >
                <option value="auto">ตามประเภทเอกสาร (สูง {layout.garudaHeightCm} ซม.)</option>
                <option value="none">ไม่ใส่ตราครุฑ</option>
              </select>
            </label>
          )}
        </div>
      )}
      {invitation && saveInvitation && (
        <InvitationSet
          invitation={invitation}
          disabled={busy || writing}
          onSave={saveInvitation}
          readAnswers={readFormAnswers}
          onError={onError}
        />
      )}
      {register && register.skipped.length > 0 && (
        <p role="alert" className="export-draft-note small">
          ข้ามแถวที่ {register.skipped.join(', ')} เพราะไม่มีชื่อ ตำแหน่ง หรือเลขหนังสือ
          {emptyRegister ? ' กรุณากรอกผู้รับก่อนส่งออก' : ' จะส่งออก ' + register.recipients.length + ' ฉบับ'}
        </p>
      )}
      {canUseForm && format === 'docx' && (
        <label className="export-form">
          จัดหน้า Word ตาม
          <select
            value={standard ? 'standard' : 'form'}
            disabled={busy}
            onChange={(e) => {
              setStandard(e.target.value === 'standard');
              setInfo(null);
            }}
          >
            <option value="form">แบบฟอร์มที่แนบ</option>
            <option value="standard">รูปแบบมาตรฐาน</option>
          </select>
        </label>
      )}
      {canUseForm && format === 'pdf' && (
        <p className="export-draft-note small muted" role="note">
          PDF ใช้รูปแบบมาตรฐาน ถ้าต้องการตามแบบฟอร์ม ส่งออก Word แล้วบันทึก PDF จาก Word
        </p>
      )}
      {form?.problem && format === 'docx' && (
        <p className="export-draft-note export-form-problem small muted" role="note">
          ไฟล์ Word จะไม่อยู่ในแบบฟอร์ม {form.name} เพราะ
          {AGENCY_FORM_PROBLEMS[form.problem] ?? 'ระบบอ่านแบบฟอร์มนี้ไม่ได้'}
        </p>
      )}
      <footer className="artifact-footer">
        {leading}
        <span className="spacer" />
        <select
          data-word-step="format"
          aria-label="รูปแบบไฟล์"
          value={format}
          onChange={(e) => {
            setFormat(e.target.value as typeof format);
            setInfo(null);
          }}
        >
          <option value="docx">Word (.docx)</option>
          <option value="pdf">PDF (.pdf)</option>
          <option value="md">Markdown (.md)</option>
        </select>
        {settings && (
          <button
            className="icon-button"
            aria-label="ตั้งค่าส่งออก"
            title="ตั้งค่าส่งออก"
            aria-expanded={open}
            aria-controls="export-settings"
            onClick={() => {
              setOpen(!open);
              try {
                localStorage.setItem(SETTINGS_KEY, open ? 'closed' : 'open');
              } catch {
                // Storage can be unavailable; the panel still works for this visit.
              }
            }}
          >
            <SlidersHorizontal size={16} />
          </button>
        )}
        {making && (
          <span className="export-waiting small muted" role="status">
            {making}
          </span>
        )}
        {writing && (
          <span className="export-waiting small muted">AI กำลังเขียนร่าง ส่งออกได้เมื่อเสร็จหรือกดหยุด</span>
        )}
        <button
          data-word-step="export"
          className="primary"
          title={writing ? 'รอ AI เขียนเสร็จ' : undefined}
          disabled={
            busy || writing || emptyRegister || !draft.trim() || (unresolvedImages && format !== 'md')
          }
          onClick={() => void run()}
        >
          <Download size={15} />
          {pendingCount ? 'ส่งออกเป็นร่าง' : 'ส่งออก'}
        </button>
      </footer>
      {!!missing.length && !writing && (
        <p className="export-draft-note small muted" role="note">
          ตรวจสอบก่อนเสนอ ยังไม่พบ {missing.join(', ')}
        </p>
      )}
      {pendingCount > 0 && !writing && !info && (
        <p className="export-draft-note small muted" role="note">
          ยังมี {pendingCount} จุดรอยืนยัน ไฟล์จะติดป้าย “ร่าง” และมีรายการท้ายไฟล์
        </p>
      )}
      {info && (
        <div className="document-export-info" role="status">
          {info.draftPending ? (
            <p className="export-check">
              ไฟล์ติดป้าย “ร่าง” รายการ {info.draftPending} จุดที่ต้องยืนยันอยู่หน้าสุดท้าย
            </p>
          ) : null}
          {info.letters && (
            <p>
              หนังสือ {info.letters} ฉบับ{' '}
              {info.format === 'pdf' ? 'ต่อกันในไฟล์เดียว' : 'แยกไฟล์ละผู้รับใน .zip'}
            </p>
          )}
          <p>ไฟล์ใช้ฟอนต์ {info.font}</p>
          {info.formRevision && <p className="export-check">{revisionText(info.formRevision)}</p>}
          {info.formName ? (
            <p>จัดลงแบบฟอร์ม {info.formName} ตรวจหน้าใน Word ก่อนเสนอ</p>
          ) : (
            <p>
              {info.garudaHeightCm ? `ตราครุฑสูง ${info.garudaHeightCm} ซม. (เฉพาะหน้าแรก)` : 'ไม่ใส่ตราครุฑ'}
            </p>
          )}
          {info.formName && info.fontEmbedding?.status === 'unavailable' && info.fontStatus !== 'missing' && (
            <p>แบบฟอร์มใช้ฟอนต์ที่ระบบไม่มีให้ฝัง ตรวจฟอนต์บนเครื่องปลายทางก่อนใช้งาน</p>
          )}
          {info.format === 'pdf' && <p>เลือก “บันทึกเป็น PDF” ในหน้าพิมพ์ ขนาด A4 ไม่ย่อหน้า</p>}
          {info.fontEmbedding?.status === 'embedded' && <p>ฝังฟอนต์ครบแล้ว เปิดและแก้ไขต่อใน Word ได้</p>}
          {info.fontEmbedding?.status === 'partial' && (
            <p>
              ฝังฟอนต์ได้บางส่วน ฟอนต์ที่ต้องตรวจบนเครื่องปลายทาง:{' '}
              {info.fontEmbedding.missingFamilies?.join(', ') || ''}
            </p>
          )}
          {info.fieldsNeedUpdate && (
            <p>หากสารบัญหรือเลขหน้ายังไม่ปรับ ให้เปิดใน Word แล้วเลือก Update Field (อัปเดตเขตข้อมูล)</p>
          )}
          {info.fontEmbedding?.status !== 'embedded' && info.fontStatus === 'missing' && (
            <p>ตรวจไม่พบฟอนต์นี้บนเครื่อง ติดตั้งฟอนต์ให้ตรงแบบก่อนตรวจหน้าใน Word</p>
          )}
          {info.fontStatus === 'unknown' && <p>ตรวจฟอนต์บนเครื่องไม่ได้ โปรดตรวจฟอนต์และหน้าใน Word</p>}
          {info.documentTool && <p>จัดหน้าตามแม่แบบร่าง ต้องเทียบแบบหน่วยงานก่อนเสนอ</p>}
        </div>
      )}
    </>
  );
}
