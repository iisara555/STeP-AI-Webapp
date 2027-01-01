import { useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import { moveFromDesktop, readDesktopFile } from './desktop-move.ts';
import type { DesktopFile, MoveCounts, MovePart, MoveResult } from './desktop-move.ts';
import type { Host } from './host.ts';

const PARTS: [MovePart, string][] = [
  ['chats', 'แชต'],
  ['memories', 'ความจำ'],
  ['skills', 'Skill ของฉัน'],
];
const FILE_ERRORS: Record<string, string> = {
  DESKTOP_FILE_NEWER: 'ไฟล์นี้มาจาก STeP Desktop รุ่นใหม่กว่าเว็บ แจ้งผู้ดูแลให้อัปเดตเว็บก่อน',
};
const outcome = (label: string, { imported, skipped, refused }: MoveCounts) =>
  [
    `${label} ย้ายแล้ว ${imported} รายการ`,
    skipped && `มีอยู่แล้ว ${skipped}`,
    refused && `ย้ายไม่ได้ ${refused}`,
  ]
    .filter(Boolean)
    .join(' ');

/** Brings a person's chats, memories and own Skills over from the file STeP Desktop saves. */
export function DesktopMove({
  host,
  onMoved,
  fail,
}: {
  host: Host;
  onMoved: () => Promise<unknown>;
  fail: (error: unknown) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<DesktopFile | null>(null);
  const [chosen, setChosen] = useState({ chats: true, memories: true, skills: true });
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<MoveResult | null>(null);
  const [problem, setProblem] = useState('');
  const busy = progress !== null;
  const parts = PARTS.filter(([part]) => file?.[part].length);

  const pick = async (picked: File) => {
    setResult(null);
    setFile(null);
    setProblem('');
    try {
      const read = readDesktopFile(await picked.text());
      if (PARTS.some(([part]) => read[part].length)) setFile(read);
      else setProblem('ไฟล์นี้ไม่มีแชต ความจำ หรือ Skill ให้ย้าย');
    } catch (error) {
      setProblem(
        FILE_ERRORS[error instanceof Error ? error.message : ''] ??
          'ไฟล์นี้ไม่ใช่ไฟล์ย้ายงานจาก STeP Desktop เลือกไฟล์ที่ได้จากปุ่ม “ย้ายไปใช้บนเว็บ”',
      );
    }
  };
  const move = async () => {
    if (!file) return;
    setProgress(0);
    try {
      setResult(await moveFromDesktop(host, file, chosen, setProgress));
      setFile(null);
      await onMoved();
    } catch (error) {
      // The file stays chosen: pressing again goes on, and nothing is added twice.
      fail(error);
    } finally {
      setProgress(null);
    }
  };

  return (
    <section className="settings-card desktop-move" aria-labelledby="desktop-move-title">
      <h3 id="desktop-move-title">ย้ายงานจาก STeP Desktop</h3>
      <p className="muted">
        ใน STeP Desktop เปิด การตั้งค่า › ความเป็นส่วนตัว กด “ย้ายไปใช้บนเว็บ” แล้วเลือกไฟล์ที่ได้ที่นี่
      </p>
      <input
        ref={picker}
        className="sr-only"
        tabIndex={-1}
        type="file"
        accept=".json,application/json"
        aria-label="เลือกไฟล์จาก STeP Desktop"
        disabled={busy}
        onChange={(event) => {
          const picked = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (picked) void pick(picked);
        }}
      />
      {problem && <p role="alert">{problem}</p>}
      {file && (
        <div className="push-pref-list" role="group" aria-label="สิ่งที่จะย้าย">
          {parts.map(([part, label]) => (
            <label className="push-pref-row" key={part}>
              <input
                type="checkbox"
                checked={chosen[part]}
                disabled={busy}
                onChange={(event) => setChosen({ ...chosen, [part]: event.currentTarget.checked })}
              />
              <span>
                {label} {file[part].length} รายการ
              </span>
            </label>
          ))}
          <p className="small muted">ไฟล์และรูปที่แนบในแชตไม่ได้ย้ายมาด้วย</p>
        </div>
      )}
      {result && (
        <div className="success-notice" role="status">
          <strong>ย้ายเสร็จแล้ว</strong>
          <ul>
            {PARTS.map(([part, label]) => result[part] && <li key={part}>{outcome(label, result[part])}</li>)}
          </ul>
          {Object.values(result).some((counts) => counts.refused > 0) && (
            <p className="small">
              รายการที่ย้ายไม่ได้มีรหัสหรือข้อมูลส่วนบุคคล ยาวเกินไป หรือเกินจำนวนที่เก็บได้
            </p>
          )}
          <p className="small">ไฟล์ที่เลือกมีข้อความแชตของคุณ ตรวจบนเว็บแล้วลบไฟล์นั้นได้เลย</p>
        </div>
      )}
      <div className="account-actions">
        {file && (
          <button
            type="button"
            className="primary"
            disabled={busy || !parts.some(([part]) => chosen[part])}
            onClick={() => void move()}
          >
            {busy ? `กำลังย้าย ${Math.round(progress * 100)}%` : 'ย้ายมาที่เว็บ'}
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => picker.current?.click()}>
          <FileUp size={16} />
          {file ? 'เลือกไฟล์อื่น' : 'เลือกไฟล์'}
        </button>
      </div>
    </section>
  );
}
