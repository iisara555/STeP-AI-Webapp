import { useEffect, useMemo, useRef, useState } from 'react';
import type { Conversation } from '../../packages/harness-core/src/contracts.ts';
import { DOCUMENT_TOOLS } from '../../packages/harness-core/vendor/desktop/document-tools.ts';
import type { ViewProps } from './App.tsx';
import { Empty, Segmented, Skeleton, bytes } from './components.tsx';
import { DeleteDocumentDialog } from './DeleteDocumentDialog.tsx';
import { FilePreviewPane } from './FilePreviewPane.tsx';
import { WorkspaceMediaCard } from './WorkspaceMediaCard.tsx';
import {
  AppWindow,
  Download,
  FileAudio,
  FileText,
  MessageSquare,
  Search,
  Shapes,
  Trash2,
  Video,
  X,
} from './icons.tsx';
import { saveBlob, type Host } from './host.ts';
import {
  artifactFilters,
  artifactType,
  groupArtifacts,
  matchesArtifact,
  type Artifact,
  type ArtifactKind,
} from './artifacts.ts';
import './artifacts.css';

const TIME = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const when = (at: string) => {
  const t = Date.parse(at);
  return Number.isFinite(t) ? TIME.format(t) : '';
};
const draftLabel = (tool?: string) => DOCUMENT_TOOLS.find((t) => t.id === tool)?.title ?? 'ร่างเอกสาร';

/** A picture's own thumbnail, fetched only when its card is about to be seen. */
function Thumb({ host, path, name }: { host: Host; path: string; name: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (near || !box.current) return;
    if (typeof IntersectionObserver === 'undefined') return setNear(true);
    const observer = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNear(true), {
      rootMargin: '400px',
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [near]);
  useEffect(() => {
    if (!near) return;
    let active = true;
    let objectUrl = '';
    host
      .download(path)
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [host, path, near]);
  return (
    <div ref={box} className="artifact-thumb picture">
      {url ? <img src={url} alt={name} /> : <Skeleton label="กำลังโหลดภาพ" fill />}
    </div>
  );
}

function Tile({ item }: { item: Artifact }) {
  const Icon =
    item.kind === 'draft'
      ? FileText
      : /\.mp4$/i.test(item.name)
        ? Video
        : item.kind === 'media'
          ? FileAudio
          : /\.html$/i.test(item.name)
            ? AppWindow
            : FileText;
  return (
    <div className={'artifact-thumb ' + item.kind} aria-hidden="true">
      <Icon size={26} />
      <span>{item.kind === 'draft' ? draftLabel(item.documentTool) : artifactType(item.name)}</span>
    </div>
  );
}

/** ผลงาน: files and drafts the AI made for this person, newest first, each one step from the task it came from. */
export function Artifacts({
  host,
  data,
  tenant,
  refresh,
  fail,
  onOpenTask,
  onUseInChat,
}: ViewProps & {
  onOpenTask: (session: Conversation) => void;
  onUseInChat?: (text: string) => void;
}) {
  const [items, setItems] = useState<Artifact[] | null>(null);
  const [filter, setFilter] = useState<'all' | ArtifactKind>('all');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Artifact | null>(null);
  const [deleting, setDeleting] = useState<Artifact | null>(null);
  const pane = useRef<HTMLDivElement>(null);
  // On a narrow screen the preview sits under the list: bring it into view when a card opens it.
  useEffect(() => {
    if (open && window.matchMedia('(max-width: 900px)').matches)
      pane.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [open?.id]);
  useEffect(() => {
    let active = true;
    host
      .call<Artifact[]>('artifacts.list', {})
      .then((list) => active && setItems(list))
      .catch((error) => {
        if (!active) return;
        setItems([]);
        fail(error);
      });
    return () => {
      active = false;
    };
    // A file deleted in เอกสาร leaves this list the next time the page opens.
  }, [host, data.documents.length]);

  const filters = useMemo(() => artifactFilters(items ?? []), [items]);
  const shownFilter = filters.some((f) => f.value === filter) ? filter : 'all';
  const shown = (items ?? []).filter(
    (i) => (shownFilter === 'all' || i.kind === shownFilter) && matchesArtifact(i, query),
  );
  const task = (item: Artifact) => data.sessions.find((s) => s.id === item.conversationId);
  const choose = (item: Artifact) => {
    if (item.kind === 'draft') {
      const session = task(item);
      if (session) onOpenTask(session);
      return;
    }
    setOpen((current) => (current?.id === item.id ? null : item));
  };
  const download = (item: Artifact) =>
    void host
      .download(item.path!)
      .then((blob) => saveBlob(blob, item.name))
      .catch(fail);

  return (
    <div className="artifacts-page page-frame">
      <div className="page-heading">
        <div>
          <h1>ผลงาน</h1>
          <p>ไฟล์ รูปภาพ และร่างเอกสารที่ AI ทำให้คุณ</p>
        </div>
      </div>
      {!!items?.length && (
        <div className="filter-bar">
          {filters.length > 1 && (
            <Segmented label="ผลงานที่แสดง" value={shownFilter} onChange={setFilter} options={filters} />
          )}
          <label className="search">
            <Search size={16} />
            <input
              aria-label="ค้นหาผลงาน"
              placeholder="ชื่อไฟล์หรือชื่องาน"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>
      )}
      {items === null && <Skeleton label="กำลังโหลดผลงาน" lines={4} />}
      <div className={open ? 'document-workspace has-preview' : 'document-workspace'}>
        <div className="artifact-groups">
          {groupArtifacts(shown).map((group) => (
            <section key={group.label} aria-label={group.label}>
              <h2 className="artifact-group">{group.label}</h2>
              <ul className="artifact-grid">
                {group.items.map((item) => {
                  const from = task(item);
                  return (
                    <li key={item.id} className={'artifact-card' + (open?.id === item.id ? ' selected' : '')}>
                      <button
                        type="button"
                        className="artifact-open"
                        aria-label={(item.kind === 'draft' ? 'เปิดงาน ' : 'ดู ') + item.name}
                        disabled={item.kind === 'draft' && !from}
                        onClick={() => choose(item)}
                      >
                        {item.kind === 'picture' && item.path ? (
                          <Thumb host={host} path={item.path} name={item.name} />
                        ) : (
                          <Tile item={item} />
                        )}
                        <span className="artifact-name" title={item.name}>
                          {item.name}
                        </span>
                        <span className="artifact-meta">
                          {item.kind !== 'draft' && item.taskTitle && (
                            <span className="artifact-task">{item.taskTitle}</span>
                          )}
                          <time dateTime={item.madeAt}>{when(item.madeAt)}</time>
                        </span>
                      </button>
                      {(item.path || (item.kind !== 'draft' && from)) && (
                        <div className="artifact-actions">
                          {item.kind !== 'draft' && from && (
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={'ไปที่งาน ' + from.title}
                              title="ไปที่งาน"
                              onClick={() => onOpenTask(from)}
                            >
                              <MessageSquare size={15} />
                            </button>
                          )}
                          {item.path && (
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={'ดาวน์โหลด ' + item.name}
                              title={item.bytes ? 'ดาวน์โหลด ' + bytes(item.bytes) : 'ดาวน์โหลด'}
                              onClick={() => download(item)}
                            >
                              <Download size={15} />
                            </button>
                          )}
                          {item.path && (
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={'ลบ ' + item.name}
                              title="ลบ"
                              onClick={() => setDeleting(item)}
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
        {open?.path && (
          <div ref={pane} className="artifacts-preview">
            {open.kind === 'media' ? (
              <section className="file-preview artifact-media-pane" aria-label={'ดูไฟล์ ' + open.name}>
                <header>
                  <strong title={open.name}>{open.name}</strong>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="ปิดตัวอย่าง"
                    onClick={() => setOpen(null)}
                  >
                    <X size={16} />
                  </button>
                </header>
                <WorkspaceMediaCard
                  key={open.id}
                  host={host}
                  kind={/\.mp4$/i.test(open.name) ? 'video' : 'audio'}
                  workspaceId={open.workspaceId}
                  documents={data.documents}
                  fileName={open.name}
                />
              </section>
            ) : (
              <FilePreviewPane
                key={open.id}
                name={open.name}
                path={open.path}
                host={host}
                onUseInChat={onUseInChat}
                onClose={() => setOpen(null)}
                fail={fail}
              />
            )}
          </div>
        )}
      </div>
      {items !== null && !shown.length && (
        <Empty
          {...(items.length ? { icon: <Shapes size={30} /> } : { art: 'media' as const })}
          title={items.length ? 'ไม่พบผลงานที่ค้น' : 'ยังไม่มีผลงาน'}
          detail={
            items.length
              ? 'ลองคำค้นที่สั้นลง'
              : 'เมื่อ AI ทำไฟล์ Word PDF PowerPoint Excel รูปภาพ เสียง หรือร่างเอกสารให้ จะเก็บไว้ที่นี่'
          }
        />
      )}
      {deleting?.path && (
        <DeleteDocumentDialog
          file={{ id: deleting.path, name: deleting.name, source_kind: 'upload' }}
          cloud
          title="ลบไฟล์"
          host={host}
          tenant={tenant}
          refresh={refresh}
          fail={fail}
          onClose={(deleted) => {
            const gone = deleting;
            setDeleting(null);
            if (!deleted) return;
            // Leaves at once; the list is read again when เอกสาร changes.
            setItems((list) => list?.filter((i) => i.path !== gone.path) ?? list);
            setOpen((current) => (current?.path === gone.path ? null : current));
          }}
        />
      )}
    </div>
  );
}
