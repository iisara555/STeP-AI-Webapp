import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Paperclip,
  ListChecks,
  AudioLines,
  CalendarDays,
  Camera,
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
  type NoteChecklist,
  type NoteTaskPreview,
  type SavedNote,
} from '../../packages/harness-core/src/ai-note.ts';
import { Meta, Modal, useInlineConfirm } from './components.tsx';
import { ApiError, type Host } from './host.ts';
import { transcribeNote } from './meeting-audio.ts';
import NoteTaskPicker from './NoteTaskPicker.tsx';
import NoteRecorder, { type RecorderStatus } from './NoteRecorder.tsx';

type View = 'import' | 'library' | 'editor' | 'record' | 'link';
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
  GOOGLE_REAUTH_REQUIRED: 'เชื่อมต่อ Google อีกครั้งในหน้าตั้งค่า',
  GOOGLE_WRITE_DISABLED: 'องค์กรปิดสิทธิ์สร้างงานใน Google Tasks',
  GOOGLE_NOT_CONFIGURED: 'เซิร์ฟเวอร์ยังไม่เปิดการสร้างงานใน Google Tasks',
  GOOGLE_SERVICE_ERROR: 'เปิด Google Tasks ไม่ได้ ลองอีกครั้งภายหลัง',
  GOOGLE_NOT_CONNECTED: 'เชื่อมต่อ Google Tasks ที่การตั้งค่า Google ก่อนสร้างงาน',
  GOOGLE_SCOPE_MISSING: 'เปิดสิทธิ์สร้างงานใน Tasks ที่การตั้งค่า Google ก่อน',
  GOOGLE_PAUSED: 'เปิดการเชื่อมต่อ Google อีกครั้งก่อนสร้างงาน',
  GOOGLE_POLICY_BLOCKED: 'Google ไม่อนุญาตให้สร้างงานในรายการนี้',
  GOOGLE_RATE_LIMIT: 'Google รับคำขอมากเกินไป ลองอีกครั้งภายหลัง',
  NOTE_OCR_FAILED: 'อ่านไม่พบข้อความ ลองใช้ภาพที่ชัดขึ้นหรือคัดลอกข้อความมาวาง',
  NOTE_OCR_UNAVAILABLE: 'เครื่องอ่านเอกสารขององค์กรยังไม่พร้อม ลองวางข้อความแทน',
  OCR_BUSY: 'เครื่องอ่านเอกสารกำลังติดคิวหลายคน รอสักครู่แล้วลองใหม่',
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
  owner,
  onClose,
  audioEnabled,
  minimized = false,
  onMinimize,
  onRecordingStatus,
}: {
  host: Host;
  /** The signed-in account (NoteRecorder). */
  owner: string;
  onClose: () => void;
  audioEnabled: boolean;
  minimized?: boolean;
  onMinimize?: () => void;
  onRecordingStatus?: (status: RecorderStatus) => void;
}) {
  const { ask: confirm, bar: confirmBar } = useInlineConfirm();
  const [view, show] = useState<View>('library');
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
  const stale = !!note.summaryStale;
  const controls = useRef<AbortController | null>(null);
  const photo = useRef<HTMLInputElement>(null);
  const pdf = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<'notes' | 'tasks'>('notes');
  const [toggling, setToggling] = useState<string>();
  const [checklists, setChecklists] = useState<NoteChecklist[]>([]);
  const [preview, setPreview] = useState<NoteTaskPreview>();
  const [saveError, setSaveError] = useState('');
  const latest = useRef(note);
  const currentVersion = useRef(saved);
  const lastWritten = useRef<NoteBody | undefined>(undefined);
  const writing = useRef<Promise<void>>(Promise.resolve());
  const draftId = useRef(crypto.randomUUID());
  const update = (patch: Partial<NoteBody>) => {
    latest.current = { ...latest.current, ...patch };
    set(latest.current);
    setSaveError('');
    change(true);
  };
  function persist(body: NoteBody) {
    const job = writing.current.then(async () => {
      if (body === lastWritten.current) return;
      const title = body.title.trim() || body.original.trim().split('\n')[0].slice(0, 120);
      const ref = currentVersion.current;
      const result = await host.call<SavedNote>('aiNote.save', {
        note: { ...body, title },
        ...(ref ? { version: ref } : { createId: draftId.current }),
      });
      currentVersion.current = { id: result.id, revision: result.revision };
      version(currentVersion.current);
      lastWritten.current = body;
      if (latest.current === body) {
        change(false);
        setSaveError('');
      }
    });
    writing.current = job.catch(() => {});
    return job;
  }
  function saveFailure(e: unknown) {
    setSaveError((e instanceof ApiError && messages[e.code]) || 'ยังบันทึกไม่ได้ ลองอีกครั้งก่อนออก');
  }
  useEffect(() => {
    if (!dirty || busy || view !== 'editor' || !note.original.trim() || note.original.length > NOTE_CHARS)
      return;
    const timer = setTimeout(() => {
      void persist(note).catch(saveFailure);
    }, 650);
    return () => clearTimeout(timer);
  }, [note, dirty, busy, view]);
  function leave(exit: boolean) {
    const finish = () => {
      if (exit) onClose();
      else {
        reset('library');
        reload((i) => i + 1);
      }
    };
    if (!dirty) {
      finish();
      return;
    }
    if (!note.original.trim() || note.original.length > NOTE_CHARS || saveError) {
      void confirm({
        question: 'กลับโดยไม่เก็บการแก้ไขล่าสุดหรือไม่',
        action: 'กลับโดยไม่เก็บ',
        danger: true,
      }).then(
        (ok) =>
          ok &&
          void perform('กำลังปิด', async () => {
            await writing.current;
            finish();
          }),
      );
      return;
    }
    void perform('บันทึกโน้ต', async () => {
      try {
        await persist(note);
        finish();
      } catch (e) {
        saveFailure(e);
      }
    });
  }
  const close = () => {
    if (toggling || (busy && !clip)) return;
    if (preview) {
      setPreview(undefined);
      fail('');
      return;
    }
    if (task) {
      edit(undefined);
      return;
    }
    if (view === 'editor') return leave(true);
    if (active && onMinimize) {
      onMinimize();
      return;
    }
    if (dirty || clip || active) {
      void confirm({
        question: 'ปิดและทิ้งสิ่งที่ยังไม่ได้บันทึกหรือไม่',
        action: 'ปิดและทิ้ง',
        danger: true,
      }).then((ok) => ok && onClose());
      return;
    }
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
    if (view !== 'library') return;
    let current = true;
    load(true);
    void (
      tab === 'notes'
        ? host.call<NoteCard[]>('aiNote.list').then((v) => {
            if (current) list(v);
          })
        : host.call<NoteChecklist[]>('aiNote.tasks').then((v) => {
            if (current) setChecklists(v);
          })
    )
      .then(undefined, () => {
        if (current) fail('เปิดคลังโน้ตไม่ได้ ลองเปิดอีกครั้ง');
      })
      .finally(() => {
        if (current) load(false);
      });
    return () => {
      current = false;
    };
  }, [host, refresh, tab, view]);
  useEffect(() => {
    root.current?.scrollTo(0, 0);
  }, [view, raw, task?.index, preview, error]);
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
    currentVersion.current = undefined;
    lastWritten.current = undefined;
    draftId.current = crypto.randomUUID();
    setSaveError('');
    setPreview(undefined);
    latest.current = empty();
    set(latest.current);
    original(true);
    toggle(true);
    fail('');
    url('');
    edit(undefined);
    search('');
    select('');
    show(v);
  }
  function back() {
    if (task) {
      edit(undefined);
      return;
    }
    if (active || busy) return;
    if (preview) {
      setPreview(undefined);
      fail('');
      return;
    }
    if (view === 'editor') return leave(false);
    if (view === 'link') {
      show('import');
      fail('');
      return;
    }
    if (clip) {
      void confirm({
        question: 'ทิ้งเสียงที่ยังไม่ได้ถอดหรือไม่',
        action: 'ทิ้งเสียงนี้',
        danger: true,
      }).then((ok) => ok && reset('library'));
      return;
    }
    reset('library');
  }
  function opened(body: NoteBody) {
    setTab('notes');
    search('');
    select('');
    fail('');
    latest.current = body;
    set(body);
    change(!!body.original.trim());
    original(true);
    keep(undefined);
    show('editor');
  }
  async function openSaved(id: string) {
    await perform('เปิดโน้ต', async () => {
      const { id: token, revision, updated: _, ...body } = await host.call<SavedNote>('aiNote.get', { id });
      reset('editor');
      currentVersion.current = { id: token, revision };
      version(currentVersion.current);
      lastWritten.current = body;
      latest.current = body;
      set(body);
      original(!body.summary && !body.tasks.length);
    });
  }
  function exportTasks() {
    if (stale || !note.original.trim()) return;
    void perform('เปิด Google Tasks', async () => {
      // Older checklists predate stable row IDs. Persist them before preparing a confirmation.
      if (note.tasks.some((t) => !t.key))
        update({ tasks: note.tasks.map((t) => ({ ...t, key: t.key || crypto.randomUUID() })) });
      await persist(latest.current);
      const data = await host.call<NoteTaskPreview>('aiNote.preview', { ...currentVersion.current });
      setPreview(data);
    });
  }
  async function homeToggle(row: NoteChecklist, index: number) {
    if (toggling) return;
    setToggling(row.id + index);
    fail('');
    try {
      const { id, revision, updated: _, ...body } = await host.call<SavedNote>('aiNote.get', { id: row.id });
      if (revision !== row.revision) {
        fail(messages.NOTE_CONFLICT);
        reload((i) => i + 1);
        return;
      }
      body.tasks[index].done = !body.tasks[index].done;
      const result = await host.call<SavedNote>('aiNote.save', { note: body, version: { id, revision } });
      setChecklists((prev) =>
        prev.map((r) => (r.id === id ? { ...r, tasks: result.tasks, revision: result.revision } : r)),
      );
    } catch (e) {
      fail((e instanceof ApiError && messages[e.code]) || 'บันทึกงานไม่ได้ ลองอีกครั้ง');
      reload((i) => i + 1);
    } finally {
      setToggling(undefined);
    }
  }
  function remove() {
    if (!saved) return;
    void confirm({ question: 'ลบโน้ตและเช็กลิสต์นี้ถาวรหรือไม่', action: 'ลบโน้ตนี้', danger: true }).then(
      (ok) => ok && removeNow(),
    );
  }
  function removeNow() {
    void perform('ลบโน้ต', async () => {
      await writing.current;
      await host.call('aiNote.remove', { ...currentVersion.current });
      reset('library');
      reload((i) => i + 1);
    });
  }
  function analyze() {
    const text = note.source === 'voice' && clean ? cleanSpeech(note.original) : note.original;
    if (!text.trim()) return fail('เพิ่มข้อความก่อนสรุป');
    if (note.summary) {
      void confirm({
        question: 'ให้ AI ขององค์กรสรุปใหม่แทนที่สรุปเดิมไหม งานที่แก้ไว้จะยังอยู่',
        action: 'แทนที่สรุปเดิม',
      }).then((ok) => ok && analyzeNow(text));
      return;
    }
    analyzeNow(text);
  }
  function analyzeNow(text: string) {
    void perform('กำลังสรุป', async () => {
      const result = await host.call<NoteAnalysis>('aiNote.analyze', { text, mode: note.mode });
      const tasks = note.tasks.length
        ? note.tasks
        : result.tasks.map((t) => ({ ...t, done: false, key: crypto.randomUUID() }));
      update({
        title: note.title.trim() || result.title,
        summary: result.summary,
        summaryStale: false,
        tasks,
      });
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
      key: task.key || crypto.randomUUID(),
      name: task.name.trim(),
      owner: task.owner.trim(),
      due: task.due.trim(),
      done: task.done,
    };
    update({ tasks });
    original(false);
    edit(undefined);
  }
  const work = checklists
    .flatMap((row) => row.tasks.map((t, index) => ({ row, t, index })))
    .filter(({ row, t }) =>
      [row.title, t.name, t.owner, t.due].join(' ').toLowerCase().includes(query.toLowerCase().trim()),
    )
    .sort((a, b) => Number(a.t.done) - Number(b.t.done));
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
              <Meta className="small" items={[labels[item.source], date.format(new Date(item.updated))]} />
            </span>
            <ChevronRight size={16} />
          </button>
        );
      })
    );
  const title = task
    ? 'รายละเอียดงาน'
    : preview
      ? 'สร้างใน Google Tasks'
      : { import: 'นำเข้า', library: 'AI Note', record: 'จดด้วยเสียง', editor: 'AI Note', link: 'YouTube' }[
          view
        ];
  return (
    <Modal className={'notes-sheet notes-' + view} title={title} onClose={close} open={!minimized}>
      <div ref={root} className="notes-inner">
        {view !== 'library' && !active && !busy && (
          <div className="note-row">
            <button className="note-back" onClick={back}>
              <ChevronLeft size={17} />
              {view === 'editor' && !task && !preview
                ? tab === 'notes'
                  ? 'โน้ตของฉัน'
                  : 'งานจากโน้ต'
                : 'กลับ'}
            </button>
            {view === 'editor' && !task && !preview && (
              <small role="status">
                {saveError
                  ? 'ยังไม่ได้บันทึก'
                  : dirty
                    ? note.original.trim()
                      ? 'กำลังบันทึก…'
                      : 'รอข้อความ'
                    : saved
                      ? 'บันทึกแล้ว'
                      : 'โน้ตใหม่'}
              </small>
            )}
          </div>
        )}
        {busy && <p role="status">{busy}…</p>}
        {error && <p role="alert">{error}</p>}
        {busy && clip && <button onClick={() => controls.current?.abort()}>ยกเลิกการถอดเสียง</button>}
        <fieldset disabled={!!busy || !!toggling} hidden={!!busy}>
          {view === 'import' && (
            <>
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
            </>
          )}
          {view === 'library' && (
            <>
              <div className="note-search">
                <Search size={18} />
                <input
                  type="search"
                  value={query}
                  placeholder={tab === 'notes' ? 'ค้นหาชื่อและข้อความย่อ' : 'ค้นหางานหรือผู้รับผิดชอบ'}
                  aria-label={tab === 'notes' ? 'ค้นหาโน้ต' : 'ค้นหางาน'}
                  onChange={(e) => {
                    search(e.target.value);
                    if (!e.target.value) select('');
                  }}
                />
              </div>
              <div className="note-tabs">
                <button
                  aria-pressed={tab === 'notes'}
                  onClick={() => {
                    setTab('notes');
                    search('');
                  }}
                >
                  โน้ตของฉัน
                </button>
                <button
                  aria-pressed={tab === 'tasks'}
                  onClick={() => {
                    setTab('tasks');
                    search('');
                    select('');
                  }}
                >
                  งานจากโน้ต
                </button>
              </div>
              {tab === 'notes' ? (
                <>
                  {query && (
                    <div className="note-filter">
                      {['', ...new Set(rows.map((r) => r.source))].map((key) => (
                        <button key={key} aria-pressed={filter === key} onClick={() => select(key)}>
                          {labels[key as NoteBody['source']] || 'ทั้งหมด'}
                        </button>
                      ))}
                    </div>
                  )}
                  {cards(filtered)}
                  {!filtered.length &&
                    !reading &&
                    (rows.length ? (
                      <p>ไม่พบโน้ต</p>
                    ) : (
                      <div className="note-empty">
                        <NotebookPen size={32} />
                        <h3>เริ่มจดโน้ตแรก</h3>
                        <p>
                          พิมพ์ อัดเสียง หรือนำเข้าไฟล์จากแถบด้านล่าง
                          <br />
                          แล้วให้ AI ช่วยสรุปและแยกงาน
                        </p>
                      </div>
                    ))}
                </>
              ) : reading ? (
                <p>เปิดรายการงาน…</p>
              ) : (
                <>
                  {!work.length && <p>{query ? 'ไม่พบงาน' : 'งานที่แยกจากโน้ตจะปรากฏที่นี่'}</p>}
                  {work.map(({ row, t, index }) => (
                    <div className="note-task" key={row.id + index}>
                      <label>
                        <input
                          type="checkbox"
                          checked={toggling === row.id + index ? !t.done : t.done}
                          aria-label={t.name}
                          onChange={() => void homeToggle(row, index)}
                        />
                      </label>
                      <button onClick={() => void openSaved(row.id)}>
                        <span>
                          <strong>{t.name}</strong>
                          <Meta className="small" items={[t.owner, t.due]} />
                          <small>จาก {row.title}</small>
                        </span>
                        <ChevronRight size={15} />
                      </button>
                    </div>
                  ))}
                  {work.length > 0 && <p>เปิดโน้ตเพื่อเลือกสร้างงานใน Google Tasks</p>}
                </>
              )}
            </>
          )}
          {view === 'record' &&
            (clip ? (
              <button className="note-primary" onClick={() => audio(clip)}>
                ลองถอดเสียงอีกครั้ง
              </button>
            ) : (
              <NoteRecorder
                owner={owner}
                enabled={audioEnabled}
                onActive={recording}
                onAudio={audio}
                onStatus={onRecordingStatus}
                onMinimize={onMinimize}
                confirm={confirm}
              />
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
              <p>อ่านเฉพาะคำบรรยายสาธารณะ หากไม่มี ให้วางข้อความถอดเสียงในหน้า “จดโน้ต” ได้</p>
              <button className="note-primary" onClick={captions}>
                อ่านคำบรรยาย
                <ArrowRight size={17} />
              </button>
            </>
          )}
          {view === 'editor' &&
            (preview ? (
              <NoteTaskPicker
                key={preview.token}
                data={preview}
                host={host}
                back={back}
                refresh={exportTasks}
                perform={perform}
                messages={messages}
              />
            ) : task ? (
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
                        if (note.tasks.length === 1 && !note.summary) original(true);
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
                <div className="note-row note-meta">
                  <small>{labels[note.source]}</small>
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
                {(note.summary || note.tasks.length > 0) && (
                  <div className="note-tabs">
                    <button aria-pressed={!raw} onClick={() => original(false)}>
                      <Sparkles size={16} />
                      สรุปและงาน
                    </button>
                    <button aria-pressed={raw} onClick={() => original(true)}>
                      ต้นฉบับ
                    </button>
                  </div>
                )}
                {raw ? (
                  <>
                    <textarea
                      className="note-original"
                      autoFocus={!saved && !note.original}
                      placeholder="พิมพ์หรือวางข้อความที่นี่…"
                      aria-label="ต้นฉบับ"
                      rows={8}
                      value={note.original}
                      maxLength={NOTE_CHARS}
                      onChange={(e) => {
                        update({ original: e.target.value, summaryStale: !!note.summary });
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
                        update({ summary: e.target.value, summaryStale: false });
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
                              {t.owner || 'ระบุผู้รับผิดชอบ'} <CalendarDays size={14} />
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
                {stale && (
                  <>
                    <p>ต้นฉบับเปลี่ยนแล้ว สรุปใหม่หรือแก้สรุปเดิม แล้วตรวจงานอีกครั้ง</p>
                    <button
                      onClick={() => {
                        update({ summary: '', summaryStale: false });
                        original(true);
                      }}
                    >
                      ล้างสรุปเดิม
                    </button>
                  </>
                )}
                {note.original.length > NOTE_CHARS && <p role="alert">{messages.NOTE_TOO_LONG}</p>}
                {saveError && (
                  <div role="alert">
                    {saveError}
                    <button
                      onClick={() => void persist(note).catch(saveFailure)}
                      disabled={!note.original.trim()}
                    >
                      ลองบันทึกอีกครั้ง
                    </button>
                  </div>
                )}
                {!raw && note.tasks.some((t) => !t.done) && (
                  <button
                    className="note-primary"
                    onClick={exportTasks}
                    disabled={stale || !note.original.trim()}
                  >
                    <ListChecks size={18} />
                    เลือกสร้างใน Google Tasks
                  </button>
                )}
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
                    className={!note.summary ? 'note-start' : ''}
                    onClick={analyze}
                    disabled={!note.original.trim() || note.original.length > NOTE_CHARS}
                  >
                    <Sparkles size={16} />
                    {note.summary
                      ? 'สรุปใหม่'
                      : note.mode === 'minutes'
                        ? 'สรุปและแยกงาน'
                        : note.mode === 'study'
                          ? 'สรุปไว้อ่านสอบ'
                          : 'ร่างอีเมล'}
                  </button>
                </div>
                <p className="note-info">
                  {note.summary
                    ? 'ตรวจชื่อและวันส่งก่อนนำไปใช้'
                    : 'เมื่อกดสรุป ระบบจะส่งข้อความให้ AI ขององค์กร'}
                  {note.tasks.length ? ' สรุปใหม่จะเก็บงานเดิม' : ''}
                </p>
                {raw && !note.summary && !note.tasks.length && (
                  <button
                    onClick={() => {
                      edit({ index: 0, name: '', owner: '', due: '', done: false });
                    }}
                    disabled={!note.original.trim()}
                  >
                    <Plus size={16} />
                    เพิ่มงานเอง
                  </button>
                )}
              </>
            ))}
        </fieldset>
      </div>
      {view === 'library' && !busy && (
        <div className="note-dock">
          <button onClick={() => opened(empty())}>
            <NotebookPen size={22} />
            จดโน้ต
          </button>
          <button onClick={() => show('record')}>
            <Mic size={22} />
            อัดเสียง
          </button>
          <button onClick={() => show('import')}>
            <Paperclip size={21} />
            นำเข้า
          </button>
        </div>
      )}
      {confirmBar}
    </Modal>
  );
}
