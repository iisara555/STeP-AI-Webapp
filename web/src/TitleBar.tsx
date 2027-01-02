import { useEffect, useId, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  FolderOpen,
  Menu,
  MessageSquareWarning,
  PanelLeft,
  Plus,
  Search,
  Share2,
  Sparkles,
  Users,
} from './icons.tsx';
import type { PresenceMember, Workspace } from '../../packages/harness-core/src/contracts.ts';
import { THEMES, type Theme } from './ThemeSelect.tsx';
export const mod =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgent) ? '⌘' : 'Ctrl+';
export type MenuItem = {
  id: string;
  label: string;
  hint?: string;
  badge?: number;
  run: () => void;
  danger?: boolean;
};
export type MenuGroup = { label: string; items: MenuItem[]; theme?: boolean };

/**
 * The app's title bar, as on Desktop: the STeP menu and sidebar toggle on the left, the command bar in the middle.
 * The web adds the workspace switcher next to the toggle, since tasks and files belong to a workspace.
 */
export function TitleBar({
  compact,
  groups,
  theme,
  onTheme,
  sidebarOpen,
  onSidebar,
  onMobileMenu,
  onPalette,
  workspaces,
  workspaceId,
  onWorkspace,
  onCreateWorkspace,
  onShare,
  onFeedback,
  onWhatsNew,
  whatsNewUnseen = false,
  adminBadgeCount = 0,
  presence,
  canBack = false,
  canForward = false,
  onBack,
  onForward,
  onTaskSlot,
}: {
  compact: boolean;
  groups: MenuGroup[];
  theme: Theme;
  onTheme: (theme: Theme) => void;
  sidebarOpen: boolean;
  onSidebar: () => void;
  onMobileMenu: () => void;
  onPalette: () => void;
  workspaces: Workspace[];
  workspaceId: string;
  onWorkspace: (id: string) => void;
  onCreateWorkspace: () => void;
  onShare?: () => void;
  /** Desktop's "แจ้งปัญหา / เสนอแนะ" icon, where the deployment offers it. */
  onFeedback?: () => void;
  /** "มีอะไรใหม่": what changed on the web; a dot marks a note the person has not opened yet. */
  onWhatsNew?: () => void;
  whatsNewUnseen?: boolean;
  /** Pending admin review items (e.g. employee Skill proposals): shows a dot on mobile's ⋯ menu. */
  adminBadgeCount?: number;
  presence?: { people?: PresenceMember[] };
  canBack?: boolean;
  canForward?: boolean;
  onBack?: () => void;
  onForward?: () => void;
  /** On a phone with a task open the bar is the task's own: the chat draws the title here (see Chat's task header). */
  onTaskSlot?: (slot: HTMLDivElement | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [compact]);
  // A phone's menu starts with the workspace picker, and iOS opens a select's own list the moment it takes focus.
  // So the panel itself takes focus: a keyboard is in the menu, and Tab reaches the picker next.
  useEffect(() => {
    if (open && compact) panel.current?.focus({ preventScroll: true });
  }, [open, compact]);
  const workspacePicker = (
    <div className="titlebar-workspace">
      <FolderOpen size={15} aria-hidden="true" />
      <select
        aria-label="เลือก workspace"
        value={workspaceId}
        onChange={(e) => {
          onWorkspace(e.target.value);
          setOpen(false);
        }}
      >
        <option value="">พื้นที่ส่วนตัว</option>
        {workspaces.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
      <button
        className="titlebar-icon"
        aria-label="สร้าง workspace"
        title="สร้าง workspace"
        onClick={() => {
          setOpen(false);
          onCreateWorkspace();
        }}
      >
        <Plus size={15} />
      </button>
    </div>
  );
  const extraActions = (
    <div className="titlebar-end">
      {presence && <OnlineMembers people={presence.people} />}
      {onWhatsNew && (
        <button
          className="titlebar-icon whats-new-button"
          aria-label={whatsNewUnseen ? 'มีอะไรใหม่ (มีรายการที่ยังไม่ได้ดู)' : 'มีอะไรใหม่'}
          title="มีอะไรใหม่"
          onClick={() => {
            setOpen(false);
            onWhatsNew();
          }}
        >
          <Sparkles size={15} />
          {whatsNewUnseen && <span className="unseen-dot" aria-hidden="true" />}
        </button>
      )}
      {onFeedback && (
        <button
          className="titlebar-icon"
          aria-label="แจ้งปัญหา / เสนอแนะ"
          title="แจ้งปัญหา / เสนอแนะ"
          onClick={() => {
            setOpen(false);
            onFeedback();
          }}
        >
          <MessageSquareWarning size={15} />
        </button>
      )}
      {onShare && (
        <button
          className="titlebar-icon"
          aria-label="เชิญทีม"
          title="เชิญทีม"
          onClick={() => {
            setOpen(false);
            onShare();
          }}
        >
          <Share2 size={15} />
        </button>
      )}
    </div>
  );
  return (
    <header
      className={compact ? (onTaskSlot ? 'titlebar mobile-bar in-task' : 'titlebar mobile-bar') : 'titlebar'}
      aria-label="แถบหัวหน้าต่าง"
    >
      <div className="titlebar-start">
        <button
          className="titlebar-icon mobile-only"
          data-tour="menu"
          aria-label="เปิดเมนู"
          onClick={onMobileMenu}
        >
          <Menu size={18} />
        </button>
        {compact && onTaskSlot && <div ref={onTaskSlot} className="mobile-task-slot" />}
        {compact && !onTaskSlot && onBack && onForward && (
          <div className="mobile-nav-history" role="group" aria-label="นำทางหน้า">
            <button
              type="button"
              className="titlebar-icon mobile-nav-btn"
              aria-label="ย้อนกลับ"
              title="ย้อนกลับ"
              disabled={!canBack}
              onClick={onBack}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              className="titlebar-icon mobile-nav-btn"
              aria-label="ไปข้างหน้า"
              title="ไปข้างหน้า"
              disabled={!canForward}
              onClick={onForward}
            >
              <ChevronRight size={18} />
            </button>
          </div>
        )}
        <div className="titlebar-menu">
          <button
            ref={trigger}
            data-tour="help"
            className="titlebar-app"
            aria-haspopup={compact ? 'dialog' : 'menu'}
            aria-expanded={open}
            aria-label="เมนู STeP"
            title="เมนู STeP"
            onClick={() => setOpen(!open)}
          >
            {compact ? (
              <>
                <Ellipsis size={21} />
                {/* On a phone "มีอะไรใหม่" and Settings sit in this menu, so their dot shows here too. */}
                {((onWhatsNew && whatsNewUnseen) || adminBadgeCount > 0) && (
                  <span className="unseen-dot" aria-hidden="true" />
                )}
              </>
            ) : (
              <>
                <span className="titlebar-mark" aria-hidden="true">
                  STeP
                </span>
                <ChevronDown size={13} />
              </>
            )}
          </button>
          {open && (
            <>
              <button
                className="menu-backdrop"
                tabIndex={-1}
                aria-hidden="true"
                onClick={() => setOpen(false)}
              />
              <div
                ref={panel}
                className="titlebar-dropdown"
                role={compact ? 'dialog' : undefined}
                tabIndex={compact ? -1 : undefined}
                aria-label="เมนู STeP"
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setOpen(false);
                    trigger.current?.focus();
                  }
                }}
              >
                {compact && (
                  <div className="mobile-workspace">
                    {workspacePicker}
                    {extraActions}
                  </div>
                )}
                <div role="menu" aria-label="เมนู STeP">
                  {groups.map((group, g) => (
                    <div className="titlebar-group" role="group" aria-label={group.label} key={group.label}>
                      <div className="titlebar-group-label">{group.label}</div>
                      {group.items.map((item, i) => (
                        <button
                          key={item.id}
                          role="menuitem"
                          className={'titlebar-item' + (item.danger ? ' titlebar-danger' : '')}
                          autoFocus={!compact && g === 0 && i === 0}
                          onClick={() => {
                            setOpen(false);
                            item.run();
                          }}
                        >
                          <span className="titlebar-item-label">
                            {item.label}
                            {item.badge && item.badge > 0 ? (
                              <span
                                className="pending-count-badge"
                                aria-label={`รอตรวจ ${item.badge} รายการ`}
                              >
                                {item.badge > 99 ? '99+' : item.badge}
                              </span>
                            ) : null}
                          </span>
                          {item.hint && <kbd>{item.hint}</kbd>}
                        </button>
                      ))}
                      {group.theme && (
                        <div className="titlebar-theme" role="group" aria-label="ธีม">
                          <span>ธีม</span>
                          {THEMES.map(([value, label]) => (
                            <button
                              key={value}
                              role="menuitemradio"
                              aria-checked={theme === value}
                              className="titlebar-chip"
                              onClick={() => {
                                setOpen(false);
                                onTheme(value);
                              }}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
        <button
          className="titlebar-icon desktop-only"
          aria-label={sidebarOpen ? 'ย่อแถบงาน' : 'ขยายแถบงาน'}
          title={sidebarOpen ? 'ย่อแถบงาน' : 'ขยายแถบงาน'}
          aria-pressed={sidebarOpen}
          onClick={onSidebar}
        >
          <PanelLeft size={16} />
        </button>
        {!compact && workspacePicker}
        {compact && !onTaskSlot && workspaceId && (
          <span className="mobile-project">{workspaces.find((w) => w.id === workspaceId)?.name}</span>
        )}
      </div>
      {/* As on Desktop: the same quiet search field on every page; the page names itself in its own title bar. */}
      {/* A task on a phone keeps search in the ⋯ menu, so its title has the width. */}
      {!(compact && onTaskSlot) && (
        <button
          className="titlebar-command"
          onClick={onPalette}
          aria-label={compact ? 'ค้นหางานหรือเนื้อหา' : undefined}
        >
          <Search size={compact ? 19 : 13} aria-hidden="true" />
          <span>ค้นหางานหรือเนื้อหา</span>
          <kbd>{mod}K</kbd>
        </button>
      )}
      {!compact && extraActions}
    </header>
  );
}

function OnlineMembers({ people }: { people?: PresenceMember[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) panel.current?.focus();
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const label = people ? `คนออนไลน์ ${people.length} คน` : 'คนออนไลน์';
  return (
    <div
      className="titlebar-presence"
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="titlebar-icon presence-trigger"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <Users size={16} aria-hidden="true" />
        {people && <span aria-hidden="true">{people.length}</span>}
      </button>
      {open && (
        <>
          <button className="menu-backdrop" type="button" tabIndex={-1} aria-hidden="true" onClick={close} />
          <section
            ref={panel}
            id={id}
            className="titlebar-dropdown presence-panel"
            aria-label="รายชื่อคนออนไลน์"
            tabIndex={-1}
          >
            <strong>{label}</strong>
            {people?.length ? (
              <ul>
                {people.map((person, index) => (
                  <li key={`${person.name}-${index}`}>
                    <span>{person.name}</span>
                    {person.you && <small>คุณ</small>}
                  </li>
                ))}
              </ul>
            ) : (
              <p>{people ? 'ยังไม่มีสมาชิกออนไลน์' : 'ยังโหลดรายชื่อไม่ได้'}</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
