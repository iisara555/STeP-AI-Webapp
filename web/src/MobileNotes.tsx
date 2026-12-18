import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  AudioLines,
  CalendarDays,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  Image as Picture,
  Link2,
  Mic,
  NotebookPen,
  PencilLine,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  NOTE_BYTES,
  NOTE_CHARS,
  cleanSpeech,
  youtubeId,
  type NoteAnalysis,
  type NoteBody,
  type NoteCard,
  type SavedNote,
} from '../../packages/harness-core/src/ai-note.ts';
import { Modal } from './components.tsx';
import { ApiError, type Host } from './host.ts';
import { transcribeNote } from './meeting-audio.ts';
import NoteRecorder from './NoteRecorder.tsx';

type View = 'capture' | 'library' | 'editor' | 'record' | 'link';
type Task = NoteBody['tasks'][number];
const labels = { text: 'ข้อความ', voice: 'เสียง', image: 'รูปภาพ', pdf: 'PDF', youtube: 'YouTube' };
const icons = { text: PencilLine, voice: AudioLines, image: Picture, pdf: FileText, youtube: Link2 };
const formats = { minutes: 'สรุปประชุม', study: 'อ่านสอบ', email: 'ร่างอีเมล' };
const empty = (source: NoteBody['source'] = 'text', original = ''): NoteBody => ({
  title: '',
  source,
  original,
  mode: 'minutes',
  summary: '',
  tasks: [],
});
const messages: Record<string, string> = {
  NOTE_OCR_FAILED: 'อ่านไม่พบข้อความ ลองใช้ภาพที่ชัดขึ้นหรือคัดลอกข้อความมาวาง',
  NOTE_OCR_UNAVAILABLE: 'เครื่องอ่านเอกสารขององค์กรยังไม่พร้อม ลองวางข้อความแทน',
  NOTE_TOO_LONG: 'ข้อความยาวเกิน 60,000 ตัวอักษรหรือเสียงเกิน 60 นาที ลองแบ่งเป็นส่วนสั้นลง',
  FILE_TOO_LARGE: 'ไฟล์ใหญ่เกินกำหนด ลองลดขนาดไฟล์',
  FILE_UNSUPPORTED: 'เลือกไฟล์ JPEG, PNG หรือ PDF',
  NOTE_LIMIT: 'มีโน้ตครบ 200 รายการแล้ว ลบโน้ตที่ไม่ใช้ก่อนเพิ่ม',
  NOTE_BUSY: 'มีงานที่กำลังอ่านอยู่ ลองใหม่อีกครั้ง',
  NOTE_CONFLICT: 'โน้ตนี้เปลี่ยนไปแล้วในอีกหน้าต่าง คัดลอกสิ่งที่แก้ไว้แล้วเปิดโน้ตล่าสุด',
  NOTE_NO_CAPTIONS: 'อ่านคำบรรยายสาธารณะไม่ได้ วางข้อความถอดเสียงของวิดีโอแทนได้',
  ACCESS_DENIED: 'ไม่สามารถเข้าถึงรายการนี้ได้ ตรวจสิทธิ์กับผู้ดูแล',
  AI_QUOTA: 'ใช้โควตา AI ครบแล้ว บันทึกต้นฉบับไว้ก่อนได้',
  QUOTA_DAILY_RUNS: 'ใช้โควตาวันนี้ครบแล้ว บันทึกต้นฉบับไว้ก่อนได้',
  PRIVACY_REVIEW_REQUIRED: 'พบข้อมูลที่ต้องตรวจสอบ กรุณาตัดข้อมูลส่วนตัวหรือข้อมูลลับออกก่อนสรุป',
  NOTE_AI_INVALID: 'AI สรุปได้ไม่ครบ ลองย่อเนื้อหาหรือบันทึกต้นฉบับไว้ก่อน',
  AI_SERVICE_ERROR: 'AI ยังไม่พร้อม บันทึกโน้ตต้นฉบับไว้ก่อนได้',
  QUOTA_DAILY_AUDIO: 'ใช้โควตาถอดเสียงวันนี้ครบแล้ว',
  AUDIO_TOO_LARGE: 'ไฟล์เสียงใหญ่เกินกำหนด',
  AUDIO_TRANSCRIPTION_FAILED: 'ถอดเสียงไม่สำเร็จ ลองอัดใหม่หรือเลือกไฟล์อื่น',
  ASR_NOT_CONFIGURED: 'ยังไม่ได้เปิดบริการถอดเสียงขององค์กร',
};
const date = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
export default function MobileNotes({
  host,
  onClose,
  audioEnabled,
}: {
  host: Host;
  onClose: () => void;
  audioEnabled: boolean;
}) {
  const [view, show] = useState<View>('capture');
  const [note, set] = useState<NoteBody>(empty);
  const [saved, version] = useState<Pick<SavedNote, 'id' | 'revision'>>();
  const [rows, list] = useState<NoteCard[]>([]);
  const [query, search] = useState('');
  const [filter, select] = useState('');
  const [link, url] = useState('');
  const [raw, original] = useState(true);
  const [clean, toggle] = useState(true);
  const [busy, wait] = useState('');
  const [active, recording] = useState(false);
  const [error, fail] = useState('');
  const [dirty, change] = useState(false);
  const [task, edit] = useState<Task & { index: number }>();
  const [clip, keep] = useState<Blob>();
  const [reading, load] = useState(true);
  const [refresh, reload] = useState(0);
  const [stale, warn] = useState(false);
  const controls = useRef<AbortController | null>(null);
  const photo = useRef<HTMLInputElement>(null);
  const pdf = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const update = (patch: Partial<NoteBody>) => {
    set((n) => ({ ...n, ...patch }));
    change(true);
  };
  const close = () => {
    if (task) {
      edit(undefined);
      return;
    }
    if (busy && !clip) return;
    if ((dirty || clip || active) && !window.confirm('ปิดและทิ้งสิ่งที่ยังไม่ได้บันทึกหรือไม่')) return;
    onClose();
  };
  useEffect(
    () => () => {
      controls.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (!dirty && !active && !clip) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [active, dirty, clip]);
  useEffect(() => {
    let current = true;
    load(true);
    void host
      .call<NoteCard[]>('aiNote.list')
      .then(
        (v) => {
          if (current) list(v);
        },
        () => {
          if (current) fail('เปิดคลังโน้ตไม่ได้ ลองเปิดอีกครั้ง');
        },
      )
      .finally(() => {
        if (current) load(false);
      });
    return () => {
      current = false;
    };
  }, [host, refresh]);
  useEffect(() => {
    root.current?.scrollTo(0, 0);
  }, [view, raw, task?.index]);
  useEffect(() => {
    const panel = root.current;
    if (!panel) return;
    // On mobile, focus can arrive before the keyboard resizes the sheet.
    const resize = new ResizeObserver(() => {
      if (document.documentElement.dataset.keyboard !== 'open') return;
      panel.querySelector('textarea:focus, input:focus')?.scrollIntoView({ block: 'nearest' });
    });
    resize.observe(panel);
    return () => resize.disconnect();
  }, []);
  async function perform(description: string, action: (signal: AbortSignal) => Promise<void>) {
    if (controls.current) return;
    const job = new AbortController();
    controls.current = job;
    wait(description);
    fail('');
    try {
      await action(job.signal);
    } catch (e) {
      if (!job.signal.aborted)
        fail((e instanceof ApiError && messages[e.code]) || 'ทำรายการไม่สำเร็จ ลองอีกครั้ง');
    } finally {
      if (controls.current === job) {
        controls.current = null;
        wait('');
      }
    }
  }
  function reset(v: View) {
    change(false);
    keep(undefined);
    version(undefined);
    set(empty());
    original(true);
    toggle(true);
    fail('');
    url('');
    edit(undefined);
    search('');
    select('');
    warn(false);
    show(v);
  }
  function back() {
    if (task) {
      edit(undefined);
      return;
    }
    if (active || busy) return;
    if (view === 'library') {
      show('capture');
      return;
    }
    if (view === 'link' && !clip) {
      fail('');
      show('capture');
      return;
    }
    if ((dirty || clip) && !window.confirm('กลับโดยไม่เก็บสิ่งที่แก้ไขหรือไม่')) return;
    reset(saved ? 'library' : 'capture');
  }
  function opened(body: NoteBody) {
    set(body);
    change(true);
    original(true);
    keep(undefined);
    show('editor');
  }
  async function openSaved(id: string) {
    if (note.original.trim() && dirty && !window.confirm('เปิดโน้ตอื่นโดยไม่เก็บข้อความที่พิมพ์หรือไม่'))
      return;
    await perform('เปิดโน้ต', async () => {
      const { id: token, revision, updated: _, ...body } = await host.call<SavedNote>('aiNote.get', { id });
      reset('editor');
      version({ id: token, revision });
      set(body);
      original(!body.summary);
    });
  }
  function save() {
    const title = note.title.trim() || note.original.trim().split('\n')[0].slice(0, 120);
    if (!title || !note.original.trim()) return fail('ระบุข้อความต้นฉบับก่อนบันทึก');
    if (stale) return fail('ต้นฉบับเปลี่ยนแล้ว สรุปอีกครั้งหรือลบสรุปเก่าก่อนบันทึก');
    void perform('บันทึกโน้ต', async () => {
      await host.call('aiNote.save', { note: { ...note, title }, version: saved });
      reset('library');
      reload((i) => i + 1);
    });
  }
  function remove() {
    if (!saved || !window.confirm('ลบโน้ตและเช็กลิสต์นี้ถาวรหรือไม่')) return;
    void perform('ลบโน้ต', async () => {
      await host.call('aiNote.remove', saved);
      reset('library');
      reload((i) => i + 1);
    });
  }
  function analyze() {
    const text = note.source === 'voice' && clean ? cleanSpeech(note.original) : note.original;
    if (!text.trim()) return fail('เพิ่มข้อความก่อนสรุป');
    if (note.summary && !window.confirm('ให้ AI ขององค์กรสรุปใหม่แทนที่สรุปเดิมไหม งานที่แก้ไว้จะยังอยู่'))
      return;
    void perform('กำลังสรุป', async () => {
      const result = await host.call<NoteAnalysis>('aiNote.analyze', { text, mode: note.mode });
      const tasks = note.tasks.length ? note.tasks : result.tasks.map((t) => ({ ...t, done: false }));
      update({ title: note.title.trim() || result.title, summary: result.summary, tasks });
      warn(false);
      original(false);
    });
  }
  function captureFile(file: File) {
    if (file.size > NOTE_BYTES) return fail('รูปภาพหรือ PDF ต้องมีขนาดไม่เกิน 10 MB');
    void perform('อ่านข้อความในไฟล์', async () => {
      const data = await host.call<{ original: string; source: 'image' | 'pdf' }>('aiNote.extract', { file });
      opened(empty(data.source, [note.original, data.original].filter(Boolean).join('\n\n')));
    });
  }
  function captions() {
    const id = youtubeId(link);
    if (!id) return fail('วางลิงก์ https ของวิดีโอ YouTube ที่ต้องการ');
    void perform('อ่านคำบรรยาย', async () => {
      const { original } = await host.call<{ original: string }>('aiNote.captions', { video: id });
      opened({ ...empty('youtube', [note.original, original].filter(Boolean).join('\n\n')), video: id });
    });
  }
  function audio(file: Blob) {
    keep(file);
    void perform('กำลังถอดเสียง', async (signal) => {
      const text = await transcribeNote(host, {
        workspace: null,
        file,
        type: file.type,
        ...(file instanceof File ? { name: file.name } : {}),
        signal,
        onUpdate: (job) => {
          if (job.progress) wait('กำลังถอดเสียง ' + job.progress.percent + '%');
        },
      });
      if (!signal.aborted) opened(empty('voice', text));
    });
  }
  function taskSave() {
    if (!task || !task.name.trim()) return;
    const tasks = note.tasks.slice();
    tasks[task.index] = {
      name: task.name.trim(),
      owner: task.owner.trim(),
      due: task.due.trim(),
      done: task.done,
    };
    update({ tasks });
    edit(undefined);
  }
  const filtered = rows.filter(
    (r) =>
      (!filter || r.source === filter) &&
      (r.title + ' ' + r.excerpt).toLowerCase().includes(query.toLowerCase().trim()),
  );
  const cards = (values: NoteCard[]) =>
    reading ? (
      <p>เปิดคลังโน้ต…</p>
    ) : (
      values.map((item) => {
        const Icon = icons[item.source];
        return (
          <button className="note-card" key={item.id} onClick={() => void openSaved(item.id)}>
            <span className={'note-type ' + item.source}>
              <Icon size={20} />
            </span>
            <span>
              <strong>{item.title}</strong>
              <small>
                {labels[item.source]} · {date.format(new Date(item.updated))}
              </small>
            </span>
            <ChevronRight size={16} />
          </button>
        );
      })
    );
  const title = task
    ? 'รายละเอียดงาน'
    : { capture: 'AI Note', library: 'คลังโน้ต', record: 'จดด้วยเสียง', editor: 'AI Note', link: 'YouTube' }[
        view
      ];
  return (
    <Modal className={'notes-sheet notes-' + view} title={title} onClose={close}>
      <div ref={root} className="notes-inner">
        {view !== 'capture' && !active && !busy && (
          <button className="note-back" onClick={back}>
            <ChevronLeft size={17} />
            กลับ
          </button>
        )}
        {busy && <p role="status">{busy}…</p>}
        {error && <p role="alert">{error}</p>}
        {busy && clip && <button onClick={() => controls.current?.abort()}>ยกเลิกการถอดเสียง</button>}
        <fieldset disabled={!!busy} hidden={!!busy}>
          {view === 'capture' && (
            <>
              <div className="note-pad">
                <textarea
                  aria-label="ข้อความโน้ต"
                  value={note.original}
                  onChange={(e) => update({ original: e.target.value })}
                  placeholder="พิมพ์หรือวางข้อความที่นี่…"
                  maxLength={NOTE_CHARS}
                />
                <div className="note-row">
                  <small>
                    {note.original.trim()
                      ? 'โน้ตส่วนตัว'
                      : audioEnabled
                        ? 'หรือแตะไมค์เพื่อจดด้วยเสียง'
                        : 'เพิ่มรูปภาพ ไฟล์ หรือลิงก์'}
                  </small>
                  {note.original.trim() ? (
                    <button className="note-mic" aria-label="เปิดข้อความที่จด" onClick={() => opened(note)}>
                      <ArrowUp size={22} />
                    </button>
                  ) : (
                    <button className="note-mic" aria-label="จดด้วยเสียง" onClick={() => show('record')}>
                      <Mic size={22} />
                    </button>
                  )}
                </div>
              </div>
              <div className="note-sources">
                <button onClick={() => photo.current?.click()}>
                  <Camera size={19} />
                  รูปภาพ
                </button>
                <button onClick={() => pdf.current?.click()}>
                  <FileText size={19} />
                  PDF
                </button>
                <button onClick={() => show('link')}>
                  <Link2 size={19} />
                  YouTube
                </button>
              </div>
              <input
                hidden
                aria-label="เลือกรูปภาพ"
                type="file"
                accept="image/jpeg,image/png"
                ref={photo}
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  if (f) captureFile(f);
                }}
              />
              <input
                hidden
                aria-label="เลือก PDF"
                type="file"
                accept="application/pdf"
                ref={pdf}
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  if (f) captureFile(f);
                }}
              />
              <div className="note-row">
                <h3>โน้ตล่าสุด</h3>
                <button onClick={() => show('library')}>
                  ดูทั้งหมด
                  <ChevronRight size={15} />
                </button>
              </div>
              {cards(rows.slice(0, 2))}
              {!rows.length && !reading && !error && <p>โน้ตที่บันทึกไว้จะแสดงที่นี่</p>}
            </>
          )}
          {view === 'library' && (
            <>
              <div className="note-search">
                <Search size={18} />
                <input
                  type="search"
                  value={query}
                  placeholder="ค้นหาชื่อและข้อความย่อ"
                  aria-label="ค้นหาโน้ต"
                  onChange={(e) => search(e.target.value)}
                />
              </div>
              <div className="note-filter">
                {['', ...new Set(rows.map((r) => r.source))].map((key) => (
                  <button key={key} aria-pressed={filter === key} onClick={() => select(key)}>
                    {labels[key as NoteBody['source']] || 'ทั้งหมด'}
                  </button>
                ))}
              </div>
              {cards(filtered)}
              {!filtered.length && !reading && <p>ไม่พบโน้ต</p>}
              <button className="note-primary" onClick={() => show('capture')}>
                <NotebookPen size={18} />
                จดด่วน
              </button>
            </>
          )}
          {view === 'record' &&
            (clip ? (
              <button className="note-primary" onClick={() => audio(clip)}>
                ลองถอดเสียงอีกครั้ง
              </button>
            ) : (
              <NoteRecorder enabled={audioEnabled} onActive={recording} onAudio={audio} />
            ))}
          {view === 'link' && (
            <>
              <input
                type="url"
                value={link}
                aria-label="ลิงก์ YouTube"
                placeholder="วางลิงก์ YouTube"
                onChange={(e) => url(e.target.value)}
              />
              <p>อ่านเฉพาะคำบรรยายสาธารณะ หากไม่มี ให้วางข้อความถอดเสียงในช่องจดด่วนแทน</p>
              <button className="note-primary" onClick={captions}>
                อ่านคำบรรยาย
                <ArrowRight size={17} />
              </button>
            </>
          )}
          {view === 'editor' &&
            (task ? (
              <div className="note-task-editor">
                <label>
                  สิ่งที่ต้องทำ
                  <input
                    value={task.name}
                    maxLength={400}
                    onChange={(e) => edit({ ...task, name: e.target.value })}
                  />
                </label>
                <label>
                  ผู้รับผิดชอบ
                  <input
                    value={task.owner}
                    maxLength={120}
                    onChange={(e) => edit({ ...task, owner: e.target.value })}
                    placeholder="ยังไม่ระบุ"
                  />
                </label>
                <label>
                  กำหนดส่ง
                  <input
                    value={task.due}
                    maxLength={100}
                    onChange={(e) => edit({ ...task, due: e.target.value })}
                    placeholder="ยังไม่ระบุ"
                  />
                </label>
                <div className="note-row">
                  {task.index < note.tasks.length && (
                    <button
                      aria-label="ลบงาน"
                      onClick={() => {
                        update({ tasks: note.tasks.filter((_, i) => i !== task.index) });
                        edit(undefined);
                      }}
                    >
                      <Trash2 size={18} />
                    </button>
                  )}
                  <button className="note-primary" disabled={!task.name.trim()} onClick={taskSave}>
                    เสร็จแล้ว
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="note-row">
                  <small>{labels[note.source]} · ส่วนตัว</small>
                  {note.video && (
                    <a
                      href={'https://www.youtube.com/watch?v=' + note.video}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      ดูวิดีโอต้นฉบับ
                    </a>
                  )}
                  {saved && (
                    <button aria-label="ลบโน้ต" onClick={remove}>
                      <Trash2 size={17} />
                    </button>
                  )}
                </div>
                <input
                  className="note-title"
                  maxLength={160}
                  aria-label="ชื่อโน้ต"
                  placeholder="ตั้งชื่อโน้ต"
                  value={note.title}
                  onChange={(e) => update({ title: e.target.value })}
                />
                <div className="note-tabs">
                  <button aria-pressed={!raw} onClick={() => original(false)}>
                    <Sparkles size={16} />
                    สรุปและงาน
                  </button>
                  <button aria-pressed={raw} onClick={() => original(true)}>
                    ต้นฉบับ
                  </button>
                </div>
                {raw ? (
                  <>
                    <textarea
                      className="note-original"
                      aria-label="ต้นฉบับ"
                      rows={8}
                      value={note.original}
                      maxLength={NOTE_CHARS}
                      onChange={(e) => {
                        update({ original: e.target.value });
                        warn(!!note.summary);
                      }}
                    />
                    {note.source === 'voice' && (
                      <>
                        {!/^\[\d+:\d+(?::\d+)?\] ผู้พูด \d+/m.test(note.original) && (
                          <p>ครั้งนี้ถอดเสียงตามเวลาได้ แต่ยังแยกผู้พูดไม่ได้</p>
                        )}
                        <label className="note-clean">
                          <input type="checkbox" checked={clean} onChange={(e) => toggle(e.target.checked)} />
                          ตัดคำฟุ่มเฟือยก่อนสรุป
                        </label>
                        {clean && (
                          <details>
                            <summary>ดูข้อความหลังตัดคำ</summary>
                            <p>{cleanSpeech(note.original)}</p>
                          </details>
                        )}
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <textarea
                      className="note-summary"
                      placeholder="เขียนสรุปเอง หรือแตะให้ AI สรุป"
                      aria-label="แก้ไขสรุป"
                      value={note.summary}
                      maxLength={12000}
                      rows={Math.max(
                        3,
                        Math.min(12, note.summary.split('\n').length + Math.ceil(note.summary.length / 38)),
                      )}
                      onChange={(e) => {
                        update({ summary: e.target.value });
                        if (!e.target.value) warn(false);
                      }}
                    />
                    <div className="note-row">
                      <h3>งานที่ต้องทำ</h3>
                      <small>
                        เสร็จแล้ว {note.tasks.filter((t) => t.done).length}/{note.tasks.length}
                      </small>
                    </div>
                    {note.tasks.map((t, i) => (
                      <div key={i} className="note-task">
                        <label>
                          <input
                            type="checkbox"
                            checked={t.done}
                            aria-label={t.name}
                            onChange={() =>
                              update({
                                tasks: note.tasks.map((other, j) =>
                                  i === j ? { ...t, done: !t.done } : other,
                                ),
                              })
                            }
                          />
                        </label>
                        <button onClick={() => edit({ ...t, index: i })}>
                          <span>
                            <strong>{t.name}</strong>
                            <small>
                              {t.owner || 'ระบุผู้รับผิดชอบ'} · <CalendarDays size={14} />
                              {t.due || 'ระบุวันส่ง'}
                            </small>
                          </span>
                          <ChevronRight size={15} />
                        </button>
                      </div>
                    ))}
                    {note.tasks.length < 60 && (
                      <button
                        onClick={() =>
                          edit({ index: note.tasks.length, name: '', owner: '', due: '', done: false })
                        }
                      >
                        <Plus size={17} />
                        เพิ่มงาน
                      </button>
                    )}
                  </>
                )}
                {stale && <p>ต้นฉบับเปลี่ยนแล้ว สรุปใหม่หรือลบข้อความสรุปเดิม และตรวจรายการงานอีกครั้ง</p>}
                {note.original.length > NOTE_CHARS && <p role="alert">{messages.NOTE_TOO_LONG}</p>}
                <div className="note-row note-ai">
                  <select
                    aria-label="รูปแบบสรุป"
                    value={note.mode}
                    onChange={(e) => update({ mode: e.target.value as NoteBody['mode'] })}
                  >
                    {Object.entries(formats).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={analyze}
                    disabled={!note.original.trim() || note.original.length > NOTE_CHARS}
                  >
                    <Sparkles size={16} />
                    {note.summary ? 'สรุปใหม่' : 'ให้ AI สรุป'}
                  </button>
                </div>
                <p className="note-info">
                  {note.summary
                    ? 'ตรวจชื่อและวันส่งก่อนบันทึก'
                    : 'เมื่อกดสรุป ระบบจะส่งข้อความให้ AI ขององค์กร'}
                  {note.tasks.length ? ' · สรุปใหม่จะเก็บงานเดิม' : ''}
                </p>
                <button
                  className="note-primary"
                  disabled={!note.original.trim() || stale || note.original.length > NOTE_CHARS}
                  onClick={save}
                >
                  <Check size={19} />
                  บันทึกโน้ต{note.tasks.length ? 'และเช็กลิสต์' : ''}
                </button>
              </>
            ))}
        </fieldset>
      </div>
    </Modal>
  );
}
