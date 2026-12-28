import {
  useEffect,
  useRef,
  useState,
  type ForwardRefExoticComponent,
  type ReactNode,
  type RefAttributes,
} from 'react';
import { MotionConfig } from 'motion/react';
import {
  Blocks,
  CalendarClock,
  Brain,
  FileText,
  FolderOpen,
  History as HistoryStill,
  Megaphone,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Shapes,
  SlidersHorizontal,
  Trash2,
  X,
  Ellipsis,
  type LucideIcon,
} from './icons.tsx';
import type { Conversation } from '../../packages/harness-core/src/contracts.ts';
import { Avatar, BrandSymbol } from './components.tsx';
import type { Page } from './App.tsx';
import { prefetchPage } from './page-loaders.ts';
import { useReducedMotion } from './reduced-motion.ts';
import { cloudMode, pageAvailable } from './gateway.ts';
import { hasDraft } from './drafts.ts';
import {
  initialSeen,
  TASK_ALERT_LABELS,
  TASK_SEEN_KEY,
  taskAlert,
} from '../../harness/desktop/src/task-alerts.ts';
import { BlocksIcon } from './animated-icons/blocks.tsx';
import { BrainIcon } from './animated-icons/brain.tsx';
import { CalendarClockIcon } from './animated-icons/calendar-clock.tsx';
import { FileTextIcon } from './animated-icons/file-text.tsx';
import { FolderOpenIcon } from './animated-icons/folder-open.tsx';
import { HistoryIcon } from './animated-icons/history.tsx';
import { MegaphoneIcon } from './animated-icons/megaphone.tsx';
import { MessageSquareIcon } from './animated-icons/message-square.tsx';
import { PlusIcon } from './animated-icons/plus.tsx';
import { ReceiptIcon } from './animated-icons/receipt.tsx';
import { SearchIcon } from './animated-icons/search.tsx';
import { ShapesIcon } from './animated-icons/shapes.tsx';
import { SlidersHorizontalIcon } from './animated-icons/sliders-horizontal.tsx';

type Handle = { startAnimation: () => void; stopAnimation: () => void };
type AnimatedIcon = ForwardRefExoticComponent<{ size?: number; className?: string } & RefAttributes<Handle>>;

const allTools: { id: Page; label: string; icon: LucideIcon; motion: AnimatedIcon; beta?: boolean }[] = [
  { id: 'document-tools', label: 'เครื่องมือร่างเอกสาร', icon: FileText, motion: FileTextIcon },
  { id: 'media', label: 'สื่อภายใน', icon: Megaphone, motion: MegaphoneIcon },
  { id: 'skills', label: 'ศูนย์รวม Skill', icon: Blocks, motion: BlocksIcon },
  { id: 'receipt', label: 'ผู้ช่วยเบิกจ่าย', icon: Receipt, motion: ReceiptIcon, beta: true },
  // Web-only pages follow Desktop's four tools.
  { id: 'documents', label: 'เอกสาร', icon: FolderOpen, motion: FolderOpenIcon },
  { id: 'memory', label: 'ความจำ', icon: Brain, motion: BrainIcon },
  { id: 'history', label: 'ค้นงานเก่า', icon: HistoryStill, motion: HistoryIcon },
  // ผลงาน: what the AI made, like Artifacts in Claude's sidebar (Cloud Workspace only).
  { id: 'artifacts', label: 'ผลงาน', icon: Shapes, motion: ShapesIcon },
  { id: 'schedules', label: 'งานตั้งเวลา', icon: CalendarClock, motion: CalendarClockIcon },
];
/** The tools this build serves; Cloud Workspace mode shows only what the Gateway supports (gateway.ts). */
export const tools = allTools.filter((t) => pageAvailable(t.id));
/**
 * Desktop's four tools, in its order. Cloud Workspace lists only these, as Desktop does, so the task list keeps the
 * height; documents, memory and the old-task search stay one step away in the STeP menu, Ctrl+K and the task menu.
 */
const DESKTOP_TOOLS: Page[] = ['document-tools', 'media', 'skills', 'receipt'];
/**
 * As on Desktop, the tools sit at the top under เริ่มงานใหม่, scheduled tasks last (Cloud: Desktop's four, then the
 * web's ผลงาน and schedules).
 */
const listedTools = tools.filter((t) =>
  cloudMode() ? [...DESKTOP_TOOLS, 'artifacts', 'schedules'].includes(t.id) : true,
);
/** Desktop's folded sidebar: its four tools with scheduled tasks before the receipt helper. */
const railTools = cloudMode()
  ? (['document-tools', 'media', 'skills', 'artifacts', 'schedules', 'receipt'] as Page[])
      .map((id) => tools.find((t) => t.id === id))
      .filter((t): t is (typeof tools)[number] => Boolean(t))
  : tools;
/** Desktop's task status words (desktop/src/messages.ts statusText). */
export const STATUS_TEXT: Record<string, string> = {
  idle: 'พร้อมเริ่ม',
  running: 'กำลังทำงาน',
  review: 'รอตรวจร่าง',
  waiting: 'รอข้อมูล',
  error: 'ไม่สำเร็จ',
  cancelled: 'หยุดแล้ว',
  interrupted: 'งานหยุดก่อนเสร็จ',
};
/** A task nobody has used yet: Desktop leaves it out of the list until it has a request or a draft. */
export const unused = (s: Conversation) => s.status === 'idle' && s.title === 'เริ่มงานใหม่' && !hasDraft(s);
const readSeen = (sessions: Conversation[]) => {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(TASK_SEEN_KEY);
  } catch {
    /* Without storage every task counts as seen. */
  }
  return initialSeen(
    stored,
    sessions.map((s) => ({ id: s.id, updatedAt: s.created_at || '' })),
  );
};
const DAY = 86_400_000;
/** Recency buckets like Desktop, newest first. Tasks without a date stay in the most recent group. */
export function groupSessions(sessions: Conversation[], now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const buckets: [string, (t: number) => boolean][] = [
    ['วันนี้', (t) => t >= today],
    ['เมื่อวาน', (t) => t >= today - DAY],
    ['7 วันที่ผ่านมา', (t) => t >= today - 7 * DAY],
    ['30 วันที่ผ่านมา', (t) => t >= today - 30 * DAY],
    ['เก่ากว่านั้น', () => true],
  ];
  const groups: { label: string; sessions: Conversation[] }[] = [];
  // As on Desktop, pinned tasks come first under their own heading.
  const pinned = sessions.filter((s) => s.pinned);
  if (pinned.length) groups.push({ label: 'ปักหมุด', sessions: pinned });
  for (const s of sessions.filter((s) => !s.pinned)) {
    const time = s.created_at ? Date.parse(s.created_at) : now.getTime();
    const label = buckets.find(([, test]) => test(time))![0];
    const group = groups.find((g) => g.label === label);
    if (group) group.sessions.push(s);
    else groups.push({ label, sessions: [s] });
  }
  return groups;
}
const readChoice = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const saveChoice = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* A convenience only: without storage the default comes back next time. */
  }
};
export const sidebarChoice = {
  read: () => readChoice('step.sidebar') !== 'rail',
  save: (full: boolean) => saveChoice('step.sidebar', full ? 'full' : 'rail'),
};

export function Sidebar({
  page,
  sessions,
  currentSession,
  team,
  skillCount,
  profile,
  update,
  mobileOpen,
  onCloseMobile,
  onPage,
  onSession,
  onTask,
  onNew,
  onUpdate,
  assistantShortcut,
  docked = [],
  settingsBadge = 0,
}: {
  page: Page;
  sessions: Conversation[];
  currentSession: string | undefined;
  /** The employee's team, which Desktop shows before each task's status. */
  team?: string;
  skillCount: number;
  profile: { initial: string; avatar: string; picture?: string; name: string; detail: string };
  update: boolean;
  mobileOpen: boolean;
  /** Tools a phone keeps in the bar under the composer instead, so each one has a single place. */
  docked?: Page[];
  onCloseMobile: () => void;
  onPage: (page: Page) => void;
  onSession: (session: Conversation) => void;
  /** Desktop's row actions, where the build supports them (Cloud Workspace). */
  onTask?: {
    pin: (session: Conversation) => void;
    rename: (session: Conversation, title: string) => void;
    remove: (session: Conversation) => void;
  };
  onNew: () => void;
  onUpdate: () => void;
  assistantShortcut?: ReactNode;
  settingsBadge?: number;
}) {
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [actionRow, setActionRow] = useState('');
  useEffect(() => {
    if (!mobileOpen) setActionRow('');
  }, [mobileOpen]);
  const renameCancelled = useRef(false);
  const panel = useRef<HTMLElement>(null);
  // The drawer always opens at the brand and เริ่มงานใหม่, not where it was last scrolled.
  useEffect(() => {
    if (mobileOpen && panel.current) panel.current.scrollTop = 0;
  }, [mobileOpen]);
  const shown = sessions.filter((s) => !unused(s) || s.id === currentSession);
  // Desktop's dots: running, or finished or stopped since the employee last opened the task (this browser only).
  // Read once the list has loaded, so the first visit counts every existing task as seen.
  const [seen, setSeen] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    if (!seen && sessions.length) setSeen(readSeen(sessions));
  }, [seen, sessions]);
  const open = sessions.find((s) => s.id === currentSession);
  useEffect(() => {
    if (!seen || !open?.created_at || seen[open.id] === open.created_at || open.status === 'running') return;
    const next = { ...seen, [open.id]: open.created_at };
    setSeen(next);
    try {
      localStorage.setItem(TASK_SEEN_KEY, JSON.stringify(next));
    } catch {
      /* A convenience only. */
    }
  }, [seen, open?.id, open?.created_at, open?.status]);
  const alertOf = (s: Conversation) => {
    if (!s.status || !seen) return undefined;
    const alert = taskAlert(
      { id: s.id, status: s.status, updatedAt: s.created_at || '' },
      [],
      [],
      seen[s.id],
    );
    return s.id === currentSession && page === 'chat' && alert !== 'running' ? undefined : alert;
  };
  // As on Desktop: the team, then the status only when it says something.
  const meta = (s: Conversation) => {
    if (!s.status)
      return [s.visibility === 'workspace' && 'แชร์ใน workspace', hasDraft(s) && 'มีร่าง']
        .filter(Boolean)
        .join(', ');
    const who = team ? team.toUpperCase() : 'ทุกทีม';
    return s.status === 'idle' ? who : `${who}, ${STATUS_TEXT[s.status] || s.status}`;
  };
  return (
    <aside ref={panel} className={'sidebar ' + (mobileOpen ? 'mobile-open' : '')} aria-label="แถบงาน">
      <div className="brand">
        <div>
          <BrandSymbol />
        </div>
        <button className="icon-button mobile-only" aria-label="ปิดเมนู" onClick={onCloseMobile}>
          <X size={18} />
        </button>
      </div>
      <button className="new-work" onClick={onNew}>
        <Plus size={18} />
        เริ่มงานใหม่
      </button>
      {assistantShortcut}
      <nav className="tools-nav" aria-label="เครื่องมือ">
        {listedTools
          .filter((t) => !docked.includes(t.id))
          .map((t) => (
            <button
              key={t.id}
              data-tour={t.id}
              className={page === t.id ? 'nav-active' : ''}
              aria-current={page === t.id ? 'page' : undefined}
              onPointerEnter={() => prefetchPage(t.id)}
              onFocus={() => prefetchPage(t.id)}
              onClick={() => onPage(t.id)}
            >
              <t.icon size={17} />
              <span className="nav-label">{t.label}</span>
              {t.id === 'skills' && skillCount > 0 && <span className="count">{skillCount}</span>}
              {t.beta && <span className="beta">ทดลอง</span>}
            </button>
          ))}
      </nav>
      <div className="sessions">
        {groupSessions(shown).map((group) => (
          <section key={group.label} aria-label={group.label}>
            <div className="session-group">{group.label}</div>
            {group.sessions.map((s) => {
              const alert = alertOf(s);
              const current = page === 'chat' && currentSession === s.id;
              if (onTask && renaming?.id === s.id)
                return (
                  <input
                    key={s.id}
                    className="session-rename"
                    aria-label="ชื่องาน"
                    autoFocus
                    maxLength={120}
                    onFocus={() => (renameCancelled.current = false)}
                    value={renaming.title}
                    onChange={(e) => setRenaming({ ...renaming, title: e.target.value })}
                    // As on Desktop: clicking away keeps the new name; Escape cancels.
                    onBlur={() => {
                      const title = renaming.title.trim();
                      setRenaming(null);
                      if (!renameCancelled.current && title && title !== s.title) onTask.rename(s, title);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        renameCancelled.current = true;
                        setRenaming(null);
                      }
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                  />
                );
              return (
                <div
                  key={s.id}
                  className={
                    'session' + (current ? ' selected' : '') + (s.id === actionRow ? ' actions-open' : '')
                  }
                >
                  <button
                    className="session-open"
                    aria-current={current ? 'true' : undefined}
                    title={[s.title, meta(s)].filter(Boolean).join('\n')}
                    onClick={() => onSession(s)}
                  >
                    {/* As on Desktop: one line per task; a saved draft is a document icon after the name. */}
                    <span>{s.title}</span>
                    {hasDraft(s) && (
                      <FileText size={13} className="session-draft" role="img" aria-label="มีผลงาน" />
                    )}
                  </button>
                  {alert && (
                    <span
                      className={'task-alert ' + alert}
                      role="img"
                      aria-label={TASK_ALERT_LABELS[alert]}
                      title={TASK_ALERT_LABELS[alert]}
                    />
                  )}
                  {onTask && (
                    <>
                      <button
                        type="button"
                        className="task-touch-options"
                        aria-label={'จัดการงาน ' + s.title}
                        aria-expanded={actionRow === s.id}
                        aria-controls={'actions-' + s.id}
                        onClick={() => setActionRow(actionRow === s.id ? '' : s.id)}
                      >
                        <Ellipsis size={16} aria-hidden="true" />
                      </button>
                      <span
                        id={'actions-' + s.id}
                        role="group"
                        aria-label={'คำสั่งสำหรับ ' + s.title}
                        className="session-actions"
                      >
                        <button
                          className="icon-button"
                          aria-label={s.pinned ? 'เลิกปักหมุด' : 'ปักหมุด'}
                          title={s.pinned ? 'เลิกปักหมุด' : 'ปักหมุด'}
                          onClick={() => onTask.pin(s)}
                        >
                          {s.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                        </button>
                        <button
                          className="icon-button"
                          aria-label="เปลี่ยนชื่อ"
                          title="เปลี่ยนชื่อ"
                          onClick={() => setRenaming({ id: s.id, title: s.title })}
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label="ลบงาน"
                          title="ลบงาน"
                          disabled={s.status === 'running'}
                          onClick={() => onTask.remove(s)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </span>
                    </>
                  )}
                </div>
              );
            })}
          </section>
        ))}
        {!shown.length && <p className="session-empty">เมื่อเริ่มงาน บทสนทนาจะอยู่ที่นี่</p>}
      </div>
      {update && (
        <div className="update-card" role="status">
          <strong>มีแอปรุ่นใหม่</strong>
          <p>บันทึกร่างที่แก้ไขก่อน แอปจะโหลดใหม่ งานที่เริ่มแล้วยังอยู่ในระบบ</p>
          <button className="primary" onClick={onUpdate}>
            <RefreshCw size={14} />
            โหลดใหม่เพื่ออัปเดต
          </button>
        </div>
      )}
      {/* Settings is a quiet gear beside the profile, as in STeP Desktop. */}
      <div className="profile">
        <Avatar id={profile.avatar} picture={profile.picture} fallback={profile.initial} />
        <div>
          <strong>{profile.name}</strong>
          <small title={profile.detail}>{profile.detail}</small>
        </div>
        {pageAvailable('settings') && (
          <button
            className={'settings-button ' + (page === 'settings' ? 'nav-active' : '')}
            aria-current={page === 'settings' ? 'page' : undefined}
            aria-label={settingsBadge > 0 ? `การตั้งค่า (รอตรวจ ${settingsBadge} รายการ)` : 'การตั้งค่า'}
            title={settingsBadge > 0 ? `การตั้งค่า · รอตรวจ ${settingsBadge} รายการ` : 'การตั้งค่า'}
            onPointerEnter={() => prefetchPage('settings')}
            onFocus={() => prefetchPage('settings')}
            onClick={() => onPage('settings')}
          >
            <SlidersHorizontal size={18} />
            {settingsBadge > 0 && (
              <span className="pending-count-badge corner" aria-hidden="true">
                {settingsBadge > 99 ? '99+' : settingsBadge}
              </span>
            )}
          </button>
        )}
      </div>
    </aside>
  );
}

/** A rail icon that plays its drawing's animation while the button is hovered or has keyboard focus. */
function RailButton({
  icon: Icon,
  still: Still,
  label,
  size = 17,
  className = '',
  tour,
  current,
  badge = 0,
  onPrefetch,
  onClick,
}: {
  icon: AnimatedIcon;
  still: LucideIcon;
  label: string;
  size?: number;
  className?: string;
  /** Marks the button for the first-time tour. */
  tour?: string;
  current?: boolean;
  badge?: number;
  onPrefetch?: () => void;
  onClick: () => void;
}) {
  const reduced = useReducedMotion();
  const icon = useRef<Handle>(null);
  const start = () => {
    onPrefetch?.();
    if (!reduced) icon.current?.startAnimation();
  };
  const stop = () => icon.current?.stopAnimation();
  const accessible = badge > 0 ? `${label} (รอตรวจ ${badge} รายการ)` : label;
  return (
    <button
      data-tour={tour}
      className={'rail-button ' + className + (current ? ' nav-active' : '')}
      aria-current={current ? 'page' : undefined}
      aria-label={accessible}
      title={badge > 0 ? `${label} · รอตรวจ ${badge} รายการ` : label}
      onClick={onClick}
      onMouseEnter={start}
      onMouseLeave={stop}
      onFocus={start}
      onBlur={stop}
    >
      {reduced ? <Still size={size} /> : <Icon ref={icon} size={size} />}
      {badge > 0 && (
        <span className="pending-count-badge corner" aria-hidden="true">
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </button>
  );
}

/** The sidebar folded to icons, as on Desktop. Each icon is named by its tooltip and accessible name. */
export function SidebarRail({
  page,
  profile,
  onPage,
  onNew,
  onPalette,
  onExpand,
  assistantShortcut,
  settingsBadge = 0,
}: {
  page: Page;
  profile: { initial: string; avatar: string; picture?: string; name: string };
  onPage: (page: Page) => void;
  onNew: () => void;
  onPalette: () => void;
  onExpand: () => void;
  assistantShortcut?: ReactNode;
  settingsBadge?: number;
}) {
  return (
    // Animations follow the computer's "reduce motion" setting.
    <MotionConfig reducedMotion="user">
      <aside className="sidebar rail" aria-label="แถบงาน">
        <div className="rail-brand">
          <BrandSymbol />
        </div>
        <RailButton
          icon={PlusIcon}
          still={Plus}
          size={18}
          className="rail-new"
          label="เริ่มงานใหม่"
          onClick={onNew}
        />
        {assistantShortcut}
        <RailButton icon={SearchIcon} still={Search} label="ค้นหางาน" onClick={onPalette} />
        <RailButton icon={MessageSquareIcon} still={MessageSquare} label="งานทั้งหมด" onClick={onExpand} />
        <span className="rail-divider" aria-hidden="true" />
        <nav aria-label="เครื่องมือ">
          {railTools.map((t) => (
            <RailButton
              key={t.id}
              icon={t.motion}
              still={t.icon}
              label={t.label}
              tour={t.id}
              current={page === t.id}
              onPrefetch={() => prefetchPage(t.id)}
              onClick={() => onPage(t.id)}
            />
          ))}
        </nav>
        <span className="rail-spacer" />
        {pageAvailable('settings') && (
          <RailButton
            icon={SlidersHorizontalIcon}
            still={SlidersHorizontal}
            size={18}
            label="การตั้งค่า"
            current={page === 'settings'}
            badge={settingsBadge}
            onPrefetch={() => prefetchPage('settings')}
            onClick={() => onPage('settings')}
          />
        )}
        <button
          className="rail-profile"
          aria-label={'บัญชีของฉัน ' + profile.name}
          title={profile.name}
          onPointerEnter={() => prefetchPage('settings')}
          onFocus={() => prefetchPage('settings')}
          onClick={() => onPage('settings')}
        >
          <Avatar id={profile.avatar} picture={profile.picture} fallback={profile.initial} />
        </button>
      </aside>
    </MotionConfig>
  );
}
