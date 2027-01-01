import type { RefObject } from 'react';
import type { Skill } from '../../packages/harness-core/src/contracts.ts';
import type { AttachedFile, ComposerUpload } from './chat-shared.ts';
import { FileAudio, FileText, LoaderCircle, Paperclip, X } from './icons.tsx';

/** Small pieces of the chat composer (Chat.tsx) that only draw what they are given. */

/** The composer's "/" menu of Skills that match what follows the slash. */
export function SlashSkillMenu({
  matches,
  active,
  activeRef,
  forTeam,
  onPick,
}: {
  matches: Skill[];
  active: Skill;
  activeRef: RefObject<HTMLButtonElement | null>;
  /** True for a Skill of the employee's own team (ทีมคุณ). */
  forTeam: (skill: Skill) => boolean;
  onPick: (skill: Skill) => void;
}) {
  return (
    <div id="composer-skills" className="slash-menu" role="listbox" aria-label="เลือก Skill">
      {matches.map((s) => {
        const current = s.id === active.id;
        return (
          <button
            key={s.id}
            id={`composer-skill-${s.skill_key}`}
            ref={current ? activeRef : undefined}
            type="button"
            tabIndex={-1}
            role="option"
            aria-selected={current}
            className={current ? 'active' : ''}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(s)}
          >
            <span className="slash-title">
              {s.title}
              {forTeam(s) && <small className="team-mark">ทีมคุณ</small>}
            </span>
            <small className="slash-desc">{s.description}</small>
            <code>/{s.skill_key}</code>
          </button>
        );
      })}
    </div>
  );
}

/** The files attached to the next request, and those still being sent with how far they are. */
export function ComposerFiles({
  attached,
  uploads,
  onRemove,
}: {
  attached: AttachedFile[];
  uploads: ComposerUpload[];
  onRemove: (file: AttachedFile) => void;
}) {
  return (
    <div className="composer-files" aria-label="ไฟล์ที่แนบกับคำขอนี้">
      {attached.map((f) => (
        <span key={f.id} className={f.previewUrl ? 'has-thumb' : undefined}>
          {f.previewUrl ? (
            <img className="composer-file-thumb" src={f.previewUrl} alt={f.name} />
          ) : (
            <Paperclip size={12} aria-hidden="true" />
          )}
          <span>{f.name}</span>
          <button
            type="button"
            aria-label={'นำไฟล์ออก ' + f.name}
            title="นำไฟล์ออก"
            onClick={() => onRemove(f)}
          >
            <X size={12} />
          </button>
        </span>
      ))}
      {uploads.map((f) => (
        <span key={f.key} className={f.previewUrl ? 'uploading has-thumb' : 'uploading'}>
          {f.previewUrl ? (
            <img className="composer-file-thumb" src={f.previewUrl} alt="" />
          ) : (
            <LoaderCircle size={12} className="spin" aria-hidden="true" />
          )}
          <span>{f.name}</span>
          <progress max={100} value={f.percent} aria-label={'กำลังส่ง ' + f.name} />
          <small aria-hidden="true">{f.percent}%</small>
          <button type="button" aria-label={'ยกเลิกการส่ง ' + f.name} title="ยกเลิกการส่ง" onClick={f.stop}>
            <X size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}

/** A meeting file being transcribed, or waiting its turn for the transcriber. */
export function TranscribeStatus({
  transcribing,
  onCancel,
}: {
  transcribing: { name: string; percent?: number; ahead?: number };
  onCancel: () => void;
}) {
  return (
    <div className="meeting-recorder-bar transcribing" role="status">
      <LoaderCircle size={15} className="spin" />
      <span className="recorder-status-text">
        {transcribing.ahead
          ? `รอคิวถอดเสียง (ก่อนหน้า ${transcribing.ahead}) ${transcribing.name}`
          : `กำลังถอดเสียง${transcribing.percent ? ` ${transcribing.percent}%` : '…'} ${transcribing.name}`}
      </span>
      <div className="recorder-actions">
        <button type="button" className="quiet" onClick={onCancel}>
          ยกเลิก
        </button>
      </div>
    </div>
  );
}

/** Two ready requests for a meeting transcript, as on Desktop. */
export function MeetingQuickAsks({ onAsk }: { onAsk: (request: string) => void }) {
  return (
    <div className="composer-chips" role="group" aria-label="คำสั่งด่วนสำหรับไฟล์เสียงประชุม">
      <button
        type="button"
        className="source-chip quiet"
        onClick={() =>
          onAsk(
            'ช่วยสรุปมติที่ประชุม ประเด็นสำคัญ และรายการงาน (Action Items พร้อมผู้รับผิดชอบและกำหนดส่ง) จากบันทึกเสียงที่ถอดข้อความไว้',
          )
        }
      >
        <FileAudio size={13} /> สรุปมติและ Action Items
      </button>
      <button
        type="button"
        className="source-chip quiet"
        onClick={() =>
          onAsk(
            'ช่วยร่างรายงานการประชุมฉบับทางการจากบันทึกเสียงที่ถอดข้อความไว้ แยกระเบียบวาระ มติ และสิ่งที่ต้องติดตาม',
          )
        }
      >
        <FileText size={13} /> ร่างรายงานการประชุม
      </button>
    </div>
  );
}
