import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DOCUMENT_TOOLS,
  fieldExample,
  formFields,
  prepareDocument,
  type DocumentAttachmentRole,
  type PreparedWork,
} from '../../packages/harness-core/src/desktop-workflows.ts';
import { invalidInvitationLinks, InvitationQrLinks } from '../../harness/desktop/src/invitation-links.tsx';
import type { InvitationRecipient } from '../../harness/desktop/src/invitation.ts';
import { InvitationRecipients, PER_LETTER_FIELDS } from './InvitationSet.tsx';
import { MeetingRecorderBar, useMeetingRecorder } from '../../harness/desktop/src/meeting-recorder.tsx';
import { Modal, Swap } from './components.tsx';
import { FileAudio, FileText, LoaderCircle, Mic, Paperclip, X } from './icons.tsx';
import { skillTitle } from '../../packages/harness-core/src/skill-labels.ts';
import type { ViewProps } from './App.tsx';
import type { PreparedAttachment } from './Chat.tsx';
import { cloudMode } from './gateway.ts';
import { ApiError } from './host.ts';
import { audioAccept, isAudioFile, meetingRecorderApi, transcribeAudio } from './meeting-audio.ts';
import { uploadAccept, uploadFile } from './uploads.ts';
import { mayCarryPictures } from './vision-images.ts';
import { isImageFileName } from './chat-images.ts';

const cloud = cloudMode();
/** The documents whose Word export can be laid into the agency's own form (the engine's document-template.ts). */
const FORM_TOOLS = new Set(['memo', 'letter', 'project', 'minutes']);

type Source = PreparedAttachment & { role: DocumentAttachmentRole };
type Form = {
  values: Record<string, string>;
  variant: string;
  source?: Source;
  /** An invitation to several organizations: one letter per row, instead of the letter's own addressee fields. */
  recipients?: InvitationRecipient[];
};
export type PrepareOptions = { attachments?: PreparedAttachment[] };

/** Desktop's one-line guidance under the form, per document (desktop/src/document-tool-app.tsx). */
function formHint(id: string, invitation: boolean, intoForm: boolean) {
  if (id === 'tor')
    return 'เลือกประเภทงานให้ตรงต้นเรื่อง หากไม่มีแบบหน่วยงานจะใช้โครงร่าง TOR และแยกข้อมูลที่ต้องยืนยัน';
  if (id === 'other')
    return 'ระบุประเภทและผลลัพธ์ที่ต้องการ แนบต้นเรื่องได้ ส่งออกเป็น Word/PDF แล้วให้เจ้าของเรื่องตรวจ ก่อนออกเลขหรือลงนาม';
  if (id === 'minutes') return 'อัดเสียงประชุมสด แนบไฟล์เสียง หรือแนบต้นเรื่อง แล้วกรอกเท่าที่ทราบ';
  if (invitation) return 'หนังสือเชิญใช้มาตรฐาน STeP ทั้งภาษาและการจัดหน้า';
  if (intoForm)
    return 'แนบแบบฟอร์ม Word จาก MIS ได้ ไฟล์ Word ที่ส่งออกจะอยู่ในแบบนั้น หากไม่แนบจะใช้แบบร่างทั่วไป';
  return 'แนบไฟล์ Word จาก MIS เป็นแบบฟอร์มได้ เพื่อใช้โครงสร้างต้นฉบับ หากไม่แนบจะใช้แบบร่างทั่วไป';
}

export function DocumentTools({
  host,
  data,
  tenant,
  workspace,
  fail,
  onPrepare,
}: ViewProps & { onPrepare: (work: PreparedWork, options?: PrepareOptions) => Promise<void> }) {
  // The owning unit is the employee's own organization unless they name a department or another unit.
  const organization = data.tenants.find((t) => t.id === tenant)?.name.trim() || '';
  const blank = (toolId: string): Form => {
    const tool = DOCUMENT_TOOLS.find((t) => t.id === toolId)!;
    return {
      values: organization && tool.fields.some((f) => f.key === 'unit') ? { unit: organization } : {},
      variant: tool.variants[0].id,
    };
  };
  const [id, setId] = useState('tor');
  // As on Desktop, each document keeps its own form while the employee looks at another.
  const [forms, setForms] = useState<Record<string, Form>>({});
  const [busy, setBusy] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [transcribing, setTranscribing] = useState<{ name: string; percent?: number; ahead?: number } | null>(
    null,
  );
  const [clearing, setClearing] = useState(false);
  const transcribeStop = useRef<AbortController | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const audioPicker = useRef<HTMLInputElement>(null);
  const tool = DOCUMENT_TOOLS.find((t) => t.id === id)!;
  const form = forms[id] ?? blank(id);
  const update = (patch: Partial<Form>, toolId = id) =>
    setForms((all) => ({ ...all, [toolId]: { ...(all[toolId] ?? blank(toolId)), ...patch } }));
  const invitation = id === 'letter' && form.variant === 'invitation';
  // The register of recipients and the QR links live with the task in the person's own Workspace.
  const invitationSet = invitation && cloud && !host.demo;
  const recipients = invitationSet ? form.recipients : undefined;
  const fields = formFields(id, form.variant).filter((f) => !recipients || !PER_LETTER_FIELDS.has(f.key));
  const links = { rsvpUrl: form.values.rsvpUrl ?? '', venueUrl: form.values.venueUrl ?? '' };
  const badLink = invitationSet && invalidInvitationLinks(links).length > 0;
  const intoForm = cloud && !host.demo && FORM_TOOLS.has(id) && !invitation;
  const workspaceId = workspace?.id ?? null;
  const canAttach = cloud || host.demo === true;

  // Meeting audio goes to the organization's ASR, as in chat (docs/meeting-audio.md): only the transcript is kept.
  const [meeting, setMeeting] = useState<{ available: boolean; minutesLeft: number } | null>(null);
  const refreshMeeting = useCallback(() => {
    if (!cloud) return;
    void host
      .call<{ available: boolean; minutesLeft: number }>('meeting.status')
      .then(setMeeting, () => setMeeting(null));
  }, [host]);
  useEffect(refreshMeeting, [refreshMeeting]);
  const meetingWorkspace = useRef(workspaceId);
  meetingWorkspace.current = workspaceId;
  const meetingApi = useMemo(() => meetingRecorderApi(host, () => meetingWorkspace.current), [host]);
  const recorder = useMeetingRecorder({
    api: cloud && meeting?.available ? meetingApi : undefined,
    audioEngine: 'ai',
    ensureSession: async () => 'web',
    onAttached: (_session, attachment) => {
      update(
        { source: { id: attachment.id, name: attachment.name, audio: true, role: 'source' } },
        'minutes',
      );
      refreshMeeting();
    },
  });
  const recording = recorder.state !== 'idle';
  const audioBusy = recording || Boolean(transcribing);
  const working = busy || attaching || audioBusy;
  const audioReady = Boolean(meeting?.available && meeting.minutesLeft > 0);

  const attachSource = async (file: File) => {
    setAttaching(true);
    try {
      const doc = await uploadFile(host, tenant, workspaceId, 'private', file);
      const name = doc.name || file.name;
      // An agency form is used for its structure only, so only a Word file can be one (Desktop's templateReady).
      const role: DocumentAttachmentRole = /\.docx$/i.test(name) && !invitation ? 'template' : 'source';
      update({
        source: {
          id: doc.id,
          name,
          ...(isImageFileName(name) && doc.file_reference ? { reference: doc.file_reference } : {}),
          ...(mayCarryPictures(name) ? { file } : {}),
          role,
        },
      });
    } catch (error) {
      fail(error);
    } finally {
      setAttaching(false);
    }
  };
  const attachAudio = async (file: File) => {
    const stop = new AbortController();
    transcribeStop.current = stop;
    setTranscribing({ name: file.name });
    try {
      const saved = await transcribeAudio(host, {
        workspace: workspaceId,
        file,
        type: file.type,
        name: file.name,
        signal: stop.signal,
        onUpdate: (job) =>
          setTranscribing({ name: file.name, percent: job.progress?.percent, ahead: job.ahead }),
      });
      update({ source: { ...saved, audio: true, role: 'source' } }, 'minutes');
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'CANCELLED')) fail(error);
    } finally {
      transcribeStop.current = null;
      setTranscribing(null);
      refreshMeeting();
    }
  };

  // UI-only example placeholder matching Desktop (document-tool-app.tsx); never sent as form values.
  const placeholder = (key: string) => {
    const example = fieldExample(tool.id, key, form.variant);
    return example ? `เช่น ${example} (เว้นไว้ได้)` : 'เว้นได้หากยังไม่มีข้อมูล';
  };
  const typed = fields.some((f) => {
    const value = form.values[f.key]?.trim();
    return value && !(f.key === 'unit' && value === organization);
  });
  const listed = recipients?.some((r) => r.recipient.trim() || r.position.trim() || r.number.trim());
  const hasInput = typed || Boolean(form.source) || Boolean(listed);
  const templateAllowed = Boolean(form.source && /\.docx$/i.test(form.source.name) && !invitation);
  // The same checks that disable the button, worded for staff so a grey button never goes unexplained.
  const blockedReason = working
    ? ''
    : !hasInput
      ? 'กรอกอย่างน้อยหนึ่งช่อง หรือแนบต้นเรื่อง แล้วจึงให้ AI ร่าง'
      : badLink
        ? 'แก้ลิงก์ QR ให้ถูกต้องก่อน'
        : '';

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>เครื่องมือร่างเอกสาร</h1>
          <p>กรอกข้อมูลต้นเรื่อง เตรียมร่าง แล้วเลือกเอกสารประกอบก่อนให้ AI ช่วย</p>
        </div>
      </div>
      {clearing && (
        <Modal title="ล้างข้อมูลในฟอร์มนี้หรือไม่?" onClose={() => setClearing(false)}>
          <p>ข้อมูลที่กรอกไว้และไฟล์แนบในแบบฟอร์มนี้จะถูกล้าง ไฟล์ที่อัปโหลดแล้วยังอยู่ในเอกสารของคุณ</p>
          <footer>
            <button type="button" autoFocus onClick={() => setClearing(false)}>
              ยกเลิก
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => {
                setForms((all) => ({ ...all, [id]: blank(id) }));
                setClearing(false);
              }}
            >
              ล้างฟอร์ม
            </button>
          </footer>
        </Modal>
      )}
      <div className="workflow-layout">
        <nav className="workflow-menu document-tool-menu" aria-label="ประเภทเอกสาร">
          {DOCUMENT_TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={id === t.id ? 'nav-active' : ''}
              aria-current={id === t.id ? 'true' : undefined}
              aria-label={t.title}
              aria-describedby={`document-tool-${t.id}`}
              disabled={audioBusy && t.id !== id}
              onClick={() => setId(t.id)}
            >
              <span>{t.title}</span>
              <small id={`document-tool-${t.id}`}>{t.description}</small>
            </button>
          ))}
        </nav>
        <form
          className="workflow-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (working || !hasInput || badLink) return;
            setBusy(true);
            try {
              const source = form.source;
              await onPrepare(
                prepareDocument(id, form.values, form.variant, source?.role ?? 'source', recipients),
                {
                  attachments: source
                    ? [
                        {
                          id: source.id,
                          name: source.name,
                          reference: source.reference,
                          file: source.file,
                          audio: source.audio,
                          ...(intoForm && source.role === 'template' ? { form: true } : {}),
                        },
                      ]
                    : [],
                },
              );
              // A started draft takes the attachment with it, as Desktop's send consumes it.
              if (source) update({ source: undefined });
            } catch (error) {
              fail(error);
            } finally {
              setBusy(false);
            }
          }}
        >
          <h2>{tool.title}</h2>
          <p className="muted">{formHint(id, invitation, intoForm)}</p>
          {/* As on Desktop: which Skills and working template this draft follows. */}
          <details className="document-skill-info">
            <summary>ขั้นตอนที่ใช้ร่างและตรวจข้อมูล</summary>
            <p>
              Skill หลัก: <strong title={tool.skill}>{skillTitle(tool.skill)}</strong>
              {tool.supportSkills.length > 0 && (
                <> ร่วมกับ {tool.supportSkills.map((k) => skillTitle(k)).join(', ')}</>
              )}
            </p>
            <p className="small muted">
              ใช้โครงสร้าง กติกา และการตรวจแหล่งข้อมูลของ Skill พร้อมแม่แบบ {tool.template.split('/').pop()}{' '}
              เพื่อร่าง หากยังไม่มีแบบหน่วยงานที่ยืนยันแล้ว ระบบจะระบุไว้ในผลตรวจ
            </p>
          </details>
          <div className="document-form-options">
            <label>
              ชนิด / เรื่อง
              <select
                value={form.variant}
                disabled={working}
                onChange={(e) => {
                  const variant = e.target.value;
                  const toInvitation = id === 'letter' && variant === 'invitation';
                  update({
                    variant,
                    // An invitation follows the STeP standard, so an attached Word form becomes its source.
                    ...(toInvitation && form.source?.role === 'template'
                      ? { source: { ...form.source, role: 'source' as const } }
                      : {}),
                  });
                }}
              >
                {tool.variants.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
            {hasInput && (
              <button type="button" className="quiet" disabled={working} onClick={() => setClearing(true)}>
                ล้างฟอร์ม
              </button>
            )}
          </div>
          {canAttach && (
            <div className="document-source">
              <div className="document-source-actions">
                <button
                  type="button"
                  className="quiet"
                  disabled={working || Boolean(form.source)}
                  onClick={() => filePicker.current?.click()}
                >
                  <Swap
                    busy={attaching}
                    label={
                      <>
                        <Paperclip size={16} />
                        แนบต้นเรื่อง / แบบฟอร์มหน่วยงาน
                      </>
                    }
                    busyLabel="กำลังแนบไฟล์…"
                  />
                </button>
                <input
                  ref={filePicker}
                  type="file"
                  hidden
                  aria-label="เลือกไฟล์ต้นเรื่อง"
                  accept={uploadAccept}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void attachSource(file);
                  }}
                />
                {id === 'minutes' && meeting?.available && (
                  <>
                    <button
                      type="button"
                      className="quiet"
                      disabled={working || Boolean(form.source) || !audioReady}
                      title={
                        audioReady
                          ? 'อัดเสียงประชุมสดจากไมโครโฟน แล้วถอดเทปสรุปมติ (สูงสุด 60 นาที)'
                          : 'วันนี้ใช้เวลาถอดเสียงครบแล้ว'
                      }
                      onClick={() => void recorder.start()}
                    >
                      <Mic size={16} />
                      อัดเสียงประชุมสด
                    </button>
                    <button
                      type="button"
                      className="quiet"
                      disabled={working || Boolean(form.source) || !audioReady}
                      title={
                        audioReady
                          ? 'แนบไฟล์เสียงประชุมเพื่อถอดเทปและสรุปมติ (MP3, M4A, WAV)'
                          : 'วันนี้ใช้เวลาถอดเสียงครบแล้ว'
                      }
                      onClick={() => audioPicker.current?.click()}
                    >
                      <FileAudio size={16} />
                      แนบไฟล์เสียงประชุม
                    </button>
                    <input
                      ref={audioPicker}
                      type="file"
                      hidden
                      aria-label="เลือกไฟล์เสียงประชุม"
                      accept={audioAccept}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file && isAudioFile(file)) void attachAudio(file);
                        else if (file) fail(new ApiError('AUDIO_UNSUPPORTED'));
                      }}
                    />
                  </>
                )}
              </div>
              {transcribing && (
                <div className="meeting-recorder-bar transcribing" role="status">
                  <LoaderCircle size={15} className="spin" />
                  <span className="recorder-status-text">
                    {transcribing.ahead
                      ? `รอคิวถอดเสียง (ก่อนหน้า ${transcribing.ahead}) ${transcribing.name}`
                      : `กำลังถอดเสียง${transcribing.percent ? ` ${transcribing.percent}%` : '…'} ${transcribing.name}`}
                  </span>
                  <div className="recorder-actions">
                    <button type="button" className="quiet" onClick={() => transcribeStop.current?.abort()}>
                      ยกเลิก
                    </button>
                  </div>
                </div>
              )}
              {/* Kept visible while recording, so switching away never leaves a live microphone without controls. */}
              {(id === 'minutes' || recording) && <MeetingRecorderBar recorder={recorder} />}
              {form.source && (
                <div className="document-source-preview">
                  <span className="document-source-name">
                    {form.source.audio ? <FileAudio size={15} /> : <FileText size={15} />}
                    <strong>{form.source.name}</strong>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={'นำต้นเรื่องออก ' + form.source.name}
                      title="นำต้นเรื่องออก"
                      disabled={working}
                      onClick={() => update({ source: undefined })}
                    >
                      <X size={15} />
                    </button>
                  </span>
                  {form.source.audio ? (
                    <small className="muted">ถอดเสียงประชุมแล้ว ตรวจข้อความในเอกสารของคุณก่อนส่งได้</small>
                  ) : (
                    <label>
                      ใช้ไฟล์แนบเป็น
                      <select
                        value={form.source.role}
                        disabled={working}
                        onChange={(e) =>
                          update({
                            source: { ...form.source!, role: e.target.value as DocumentAttachmentRole },
                          })
                        }
                      >
                        <option value="source">ต้นเรื่องของงานนี้</option>
                        <option value="template" disabled={!templateAllowed}>
                          {!templateAllowed
                            ? 'แบบฟอร์ม / ตัวอย่าง (เฉพาะไฟล์ Word .docx)'
                            : intoForm
                              ? 'แบบฟอร์ม (ส่งออก Word ลงแบบนี้)'
                              : 'แบบฟอร์ม / ตัวอย่าง (ใช้เฉพาะโครงสร้าง)'}
                        </option>
                      </select>
                    </label>
                  )}
                  {form.source.role === 'template' && (
                    <small className="muted">
                      AI ใช้เฉพาะโครงสร้างและชื่อช่องของแบบ ไม่ใช้ชื่อคน เลขที่ วันที่
                      หรือตัวเลขตัวอย่างในไฟล์
                    </small>
                  )}
                </div>
              )}
              <p className="small muted">
                แนบได้ 1 ไฟล์ หรือวางข้อมูลด้านล่าง ไฟล์เก็บในเอกสารส่วนตัวของคุณ และส่งให้ AI เมื่อกดส่งคำขอ
              </p>
            </div>
          )}
          {invitation && <p className="small muted">กรอกเท่าที่ทราบ ตัวอย่างในช่องมีไว้ดูวิธีกรอก</p>}
          {invitationSet && (
            <InvitationRecipients
              recipients={recipients}
              values={form.values}
              disabled={working}
              onChange={update}
            />
          )}
          <div className="form-grid">
            {fields.map((f) => (
              <label key={f.key} className={f.multiline ? 'full-width' : ''}>
                {f.label}
                {f.multiline ? (
                  <textarea
                    rows={3}
                    maxLength={1800}
                    value={form.values[f.key] || ''}
                    placeholder={placeholder(f.key)}
                    disabled={working}
                    onChange={(e) => update({ values: { ...form.values, [f.key]: e.target.value } })}
                  />
                ) : (
                  <input
                    maxLength={500}
                    value={form.values[f.key] || ''}
                    placeholder={placeholder(f.key)}
                    disabled={working}
                    onChange={(e) => update({ values: { ...form.values, [f.key]: e.target.value } })}
                  />
                )}
                {f.missingAction === 'draft-proposal' && (
                  <small className="muted">AI ช่วยเสนอร่างให้พิจารณา</small>
                )}
                {f.key === 'unit' && organization && form.values.unit === organization ? (
                  <small className="muted">
                    ค่าเริ่มต้นจากองค์กรของคุณ เติมฝ่ายหรือแก้เป็นหน่วยงานอื่นได้
                  </small>
                ) : (
                  f.hint && <small className="muted">{f.hint}</small>
                )}
              </label>
            ))}
          </div>
          {invitationSet && (
            <InvitationQrLinks
              value={links}
              disabled={working}
              onChange={(next) => update({ values: { ...form.values, ...next } })}
            />
          )}
          <p className="small muted">
            ช่องที่ยังไม่มีหลักฐานจะคง “รอยืนยัน” ร่างนี้ยังไม่ใช่การอนุมัติ การออกเลขหนังสือ หรือการลงนาม
            ฟอร์มจะถูกบันทึกในบทสนทนาส่วนตัวเมื่อกดเตรียมงาน
          </p>
          {blockedReason && (
            <p id="document-draft-reason" className="small muted" role="status">
              {blockedReason}
            </p>
          )}
          <button
            className="primary"
            disabled={working || !hasInput || badLink}
            aria-describedby={blockedReason ? 'document-draft-reason' : undefined}
          >
            <Swap busy={busy} label="เตรียมร่างในบทสนทนา" busyLabel="กำลังเตรียมร่าง" />
          </button>
        </form>
      </div>
    </>
  );
}
