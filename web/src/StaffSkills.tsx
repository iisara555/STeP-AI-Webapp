import { useCallback, useEffect, useState } from 'react';
import type { Skill } from '../../packages/harness-core/src/contracts.ts';
import type { ViewProps } from './App.tsx';
import { ErrorNotice, Modal, Segmented, Skeleton, Swap, useInlineConfirm } from './components.tsx';
import { Check, AlertCircle } from './icons.tsx';
import './staff-skills.css';

// The import limit enforced by the Gateway's Workspace contract.
const PERSONAL_SKILL_CHARS = 18_000;
/** The same limit plus the file's own header, as the Gateway takes an edited Skill. */
const SKILL_FILE_CHARS = PERSONAL_SKILL_CHARS + 1000;

export type SkillReview = {
  status: 'pass' | 'warn' | 'fail';
  findings: { level: 'fail' | 'warn'; line?: number; message: string }[];
};
type Preview = { text: string; review: SkillReview };
type OwnSkillDetail = Skill &
  Preview & {
    digest: string;
    fixable: boolean;
    proposable: boolean;
    proposal?: {
      status: 'pending' | 'published' | 'declined';
      note: string;
      publishedKey: string;
      current: boolean;
    };
  };

/** What the Harness's review of the Standard and safety found, worst first. It advises; it approves nothing. */
export function SkillReviewNotes({ review }: { review: SkillReview }) {
  const findings = [...review.findings].sort((a, b) => a.level.localeCompare(b.level));
  return (
    <div className={'skill-review ' + review.status}>
      <strong>
        {review.status === 'pass' ? (
          <Check size={16} aria-hidden="true" />
        ) : (
          <AlertCircle size={16} aria-hidden="true" />
        )}
        {review.status === 'pass'
          ? 'ผ่านมาตรฐาน STeP'
          : review.status === 'warn'
            ? 'ผ่านมาตรฐาน STeP แต่มีข้อควรดู'
            : 'ยังไม่ผ่านมาตรฐาน STeP'}
      </strong>
      {findings.length > 0 && (
        <ul>
          {findings.map((finding, i) => (
            <li key={i}>
              {finding.message}
              {finding.line ? ` (บรรทัด ${finding.line})` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One failure at a time, shown inside the dialog the person is in. */
function useWork() {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(async (name: string, job: () => Promise<void>) => {
    setBusy(name);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(e);
    } finally {
      setBusy('');
    }
  }, []);
  const notice = error != null && <ErrorNotice error={error} onDismiss={() => setError(null)} />;
  return { busy, run, notice };
}

/**
 * "เพิ่ม Skill ของฉัน": the AI writes it from three plain answers, or the person brings a file. It stays mounted while
 * closed, so closing it by mistake (or while the AI works) loses no answers.
 */
export function AddSkill({
  host,
  open,
  onClose,
  onSaved,
}: {
  host: ViewProps['host'];
  open: boolean;
  onClose: () => void;
  onSaved: (skill: Skill) => void;
}) {
  const [way, setWay] = useState<'ai' | 'file'>('ai');
  const [answers, setAnswers] = useState({ task: '', steps: '', example: '' });
  const [draft, setDraft] = useState<Preview | null>(null);
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [fileError, setFileError] = useState('');
  const { busy, run, notice } = useWork();
  const answer = (key: keyof typeof answers) => ({
    value: answers[key],
    disabled: Boolean(busy),
    onChange: (e: { target: { value: string } }) => setAnswers({ ...answers, [key]: e.target.value }),
  });
  const pickFile = async (file: File) => {
    setFileError('');
    try {
      if (!/\.(?:md|markdown|txt)$/i.test(file.name) || file.size > PERSONAL_SKILL_CHARS * 4)
        throw new Error('invalid');
      const markdown = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (!markdown.trim() || markdown.length > PERSONAL_SKILL_CHARS) throw new Error('invalid');
      setText(markdown);
      setFileName(file.name.slice(0, 120));
    } catch {
      setFileError('เลือกไฟล์ Markdown หรือ TXT แบบ UTF-8 ที่มีข้อความไม่เกิน 18,000 ตัวอักษร');
    }
  };
  const save = (skillText: string, name: string) =>
    run('save', async () =>
      onSaved(await host.call<Skill>('skill.import', { text: skillText, fileName: name })),
    );
  return (
    <Modal title="เพิ่ม Skill ของฉัน" className="skill-form" open={open} onClose={onClose}>
      {!draft && (
        <Segmented
          label="วิธีเพิ่ม Skill"
          value={way}
          onChange={setWay}
          options={[
            { value: 'ai', label: 'ให้ AI ช่วยร่าง' },
            { value: 'file', label: 'ใช้ไฟล์ที่มี' },
          ]}
        />
      )}
      {notice}
      {draft ? (
        <>
          <SkillReviewNotes review={draft.review} />
          <label>
            ฉบับร่าง แก้ได้ก่อนบันทึก
            <textarea
              rows={14}
              value={draft.text}
              maxLength={PERSONAL_SKILL_CHARS}
              disabled={Boolean(busy)}
              onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            />
          </label>
          <footer>
            <button type="button" disabled={Boolean(busy)} onClick={() => setDraft(null)}>
              กลับไปแก้คำตอบ
            </button>
            <button
              type="button"
              className="primary"
              disabled={Boolean(busy) || !draft.text.trim()}
              onClick={() => void save(draft.text, '')}
            >
              <Swap busy={busy === 'save'} label="บันทึก Skill" busyLabel="กำลังบันทึก" />
            </button>
          </footer>
        </>
      ) : way === 'ai' ? (
        <>
          <label>
            งานนี้คืออะไร และใช้เมื่อไร
            <textarea
              rows={2}
              maxLength={2000}
              placeholder="เช่น ร่างอีเมลขอจองห้องประชุม ใช้เมื่อมีคนขอให้จองห้องให้"
              {...answer('task')}
            />
          </label>
          <label>
            ทำทีละขั้นอย่างไร
            <textarea
              rows={5}
              maxLength={6000}
              placeholder="เช่น 1. ถามวัน เวลา และจำนวนคน 2. ร่างอีเมลให้หัวหน้าตรวจก่อนส่ง"
              {...answer('steps')}
            />
          </label>
          <label>
            ตัวอย่างผลงานที่ดี (ถ้ามี)
            <textarea rows={3} maxLength={6000} {...answer('example')} />
          </label>
          <footer>
            <button
              type="button"
              className="primary"
              disabled={Boolean(busy) || !answers.task.trim() || !answers.steps.trim()}
              onClick={() =>
                void run('draft', async () => setDraft(await host.call<Preview>('skill.draft', answers)))
              }
            >
              <Swap busy={busy === 'draft'} label="ให้ AI ร่าง Skill" busyLabel="AI กำลังร่าง" />
            </button>
          </footer>
        </>
      ) : (
        <>
          <label>
            เลือกไฟล์ Skill
            <input
              type="file"
              accept=".md,.markdown,.txt"
              disabled={Boolean(busy)}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void pickFile(file);
              }}
            />
          </label>
          {fileError && <p role="alert">{fileError}</p>}
          <label>
            คำแนะนำ Skill
            <textarea
              rows={10}
              value={text}
              maxLength={PERSONAL_SKILL_CHARS}
              disabled={Boolean(busy)}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <footer>
            <button
              type="button"
              className="primary"
              disabled={Boolean(busy) || !text.trim()}
              onClick={() => void save(text, fileName)}
            >
              <Swap busy={busy === 'save'} label="บันทึก Skill" busyLabel="กำลังบันทึก" />
            </button>
          </footer>
        </>
      )}
    </Modal>
  );
}

function proposalText(proposal: NonNullable<OwnSkillDetail['proposal']>) {
  const which = proposal.current ? '' : ' (ฉบับก่อนแก้)';
  if (proposal.status === 'pending') return `รอผู้ดูแลพิจารณา${which}`;
  if (proposal.status === 'published')
    return `ผู้ดูแลเผยแพร่แล้ว เรียกด้วย /${proposal.publishedKey}${which}`;
  return `ผู้ดูแลยังไม่รับ${which}${proposal.note ? ': ' + proposal.note : ''}`;
}

/** One of the person's own Skills: read it, correct it (by hand or by the AI), offer it to the organization, delete it. */
export function OwnSkill({
  host,
  skill,
  onClose,
  onChanged,
}: {
  host: ViewProps['host'];
  skill: Skill;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<OwnSkillDetail | null>(null);
  /** The text being edited, with what an AI rewrite said about itself. */
  const [edit, setEdit] = useState<{ text: string; review?: SkillReview; missing?: string[] } | null>(null);
  const { busy, run, notice } = useWork();
  const { ask, bar } = useInlineConfirm();
  const key = skill.skill_key;
  const load = useCallback(
    async () => setDetail(await host.call<OwnSkillDetail>('skill.read', { key })),
    [host, key],
  );
  useEffect(() => void run('load', load), [run, load]);
  const save = () =>
    run('save', async () => {
      await host.call('skill.save', { key, text: edit!.text, digest: detail!.digest });
      setEdit(null);
      await load();
      onChanged();
    });
  const propose = async () => {
    const ok = await ask({
      question:
        'ส่ง Skill นี้ทั้งฉบับ พร้อมชื่อ ทีม และอีเมลของคุณ ให้ผู้ดูแลพิจารณา หากเปิดแจ้งเตือน Telegram ระบบจะส่งเฉพาะจำนวนรายการและทางเข้าหน้าตรวจ',
      action: 'ส่งให้ผู้ดูแล',
    });
    if (ok)
      await run('propose', async () => {
        await host.call('skill.propose', { key, digest: detail!.digest });
        await load();
      });
  };
  const remove = async () => {
    const waiting = detail?.proposal?.status === 'pending';
    const ok = await ask({
      question: 'ลบ Skill นี้ กู้คืนไม่ได้' + (waiting ? ' และยกเลิกข้อเสนอที่รออยู่' : ''),
      action: 'ลบ Skill',
      danger: true,
    });
    if (ok)
      await run('remove', async () => {
        await host.call('skill.remove', { key });
        onChanged();
        onClose();
      });
  };
  return (
    <Modal
      title={detail?.title ?? skill.title}
      className={edit ? 'wide skill-form' : undefined}
      onClose={onClose}
    >
      {notice}
      {!detail ? (
        busy && <Skeleton label="กำลังอ่านรายละเอียด Skill" lines={4} />
      ) : edit ? (
        <>
          {edit.review && <SkillReviewNotes review={edit.review} />}
          {edit.missing && edit.missing.length > 0 && (
            <div className="skill-review warn" role="alert">
              <strong>
                <AlertCircle size={16} aria-hidden="true" />
                เนื้อหาเดิมหายไป {edit.missing.length} บรรทัด
              </strong>
              <ul>
                {edit.missing.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          )}
          <label>
            แก้ไข Skill
            <textarea
              rows={16}
              value={edit.text}
              maxLength={SKILL_FILE_CHARS}
              disabled={Boolean(busy)}
              onChange={(e) => setEdit({ ...edit, text: e.target.value })}
            />
          </label>
          <footer>
            <button type="button" disabled={Boolean(busy)} onClick={() => setEdit(null)}>
              ยกเลิก
            </button>
            <button
              type="button"
              className="primary"
              disabled={Boolean(busy) || !edit.text.trim() || edit.text === detail.text}
              onClick={() => void save()}
            >
              <Swap busy={busy === 'save'} label="บันทึก Skill" busyLabel="กำลังบันทึก" />
            </button>
          </footer>
        </>
      ) : (
        <>
          <p>{detail.description}</p>
          <p className="small muted">เรียกในแชตด้วย /{key}</p>
          {detail.proposal && (
            <p className="skill-proposal" role="status">
              {proposalText(detail.proposal)}
            </p>
          )}
          <SkillReviewNotes review={detail.review} />
          <details>
            <summary>อ่านคำแนะนำ Skill</summary>
            <pre className="source-text">{detail.instructions}</pre>
          </details>
          <footer>
            <button type="button" className="quiet" disabled={Boolean(busy)} onClick={() => void remove()}>
              ลบ
            </button>
            <button type="button" disabled={Boolean(busy)} onClick={() => setEdit({ text: detail.text })}>
              แก้ไข
            </button>
            {detail.fixable && (
              <button
                type="button"
                className={detail.proposable ? undefined : 'primary'}
                disabled={Boolean(busy)}
                onClick={() =>
                  void run('fix', async () => {
                    const made = await host.call<Preview & { coverage: { missing: string[] } }>('skill.fix', {
                      key,
                    });
                    setEdit({ text: made.text, review: made.review, missing: made.coverage.missing });
                  })
                }
              >
                <Swap busy={busy === 'fix'} label="ให้ AI แก้ตามมาตรฐาน" busyLabel="AI กำลังแก้" />
              </button>
            )}
            {detail.proposable && !detail.proposal?.current && (
              <button
                type="button"
                className="primary"
                disabled={Boolean(busy)}
                onClick={() => void propose()}
              >
                <Swap busy={busy === 'propose'} label="เสนอให้องค์กรใช้" busyLabel="กำลังส่ง" />
              </button>
            )}
          </footer>
        </>
      )}
      {bar}
    </Modal>
  );
}
