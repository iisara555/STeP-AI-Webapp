import { useEffect, useMemo, useRef, useState } from 'react';
import type { Conversation, Skill, Snapshot } from '../../packages/harness-core/src/contracts.ts';
import { Search } from './icons.tsx';
import { STATUS_TEXT, tools, unused } from './Sidebar.tsx';
import { pageAvailable } from './gateway.ts';
import { mod } from './TitleBar.tsx';
import type { Theme } from './ThemeSelect.tsx';
import type { Page } from './routes.ts';

type Item = { id: string; group: string; label: string; hint?: string; run: () => void };
// Thai has no case, but Latin names should match regardless of case, hyphens or dots (Desktop's fold).
const fold = (value: string) =>
  value
    .toLowerCase()
    .replace(/[-_.\s]+/g, ' ')
    .trim();
/** Desktop's shortcuts for the pages the web has (desktop/src/commands.ts). */
const HINTS: Partial<Record<Page, string>> = {
  memory: mod + 'Shift+M',
  schedules: mod + 'Shift+B',
  settings: mod + ',',
};

/**
 * Desktop's command bar: a search strip at the top of the window, the five latest tasks first, then commands with
 * their shortcuts, Skills and older tasks. Arrows move, Enter runs, Esc closes.
 */
export function CommandPalette({
  data,
  tenant,
  sessions,
  onClose,
  onNew,
  onTheme,
  onSearchAll,
  onTour,
  onPage,
  onSkill,
  onSession,
}: {
  data: Snapshot;
  tenant: string;
  sessions: Conversation[];
  onClose: () => void;
  onNew: () => void;
  onTheme: (theme: Theme) => void;
  onSearchAll: (query: string) => void;
  /** Replays the first-time tour, where this app keeps one (Desktop: "ดูทัวร์แนะนำอีกครั้ง"). */
  onTour?: () => void;
  onPage: (page: string) => void;
  onSkill: (skill: Skill) => void;
  onSession: (session: Conversation) => void;
}) {
  const [query, setQuery] = useState(''),
    [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const items = useMemo(() => {
    const recent = sessions.filter((s) => !unused(s));
    const task = (group: string) => (s: Conversation) => ({
      id: 'session-' + s.id,
      group,
      label: s.title,
      hint: s.status ? STATUS_TEXT[s.status] : s.visibility === 'workspace' ? 'แชร์ใน workspace' : undefined,
      run: () => onSession(s),
    });
    const pages: [Page, string][] = [
      ...tools.map((t): [Page, string] => [t.id, t.label]),
      ['settings', 'การตั้งค่า'],
      ['help', 'คู่มือและความสามารถ'],
    ];
    const list: Item[] = [
      ...recent.slice(0, 5).map(task('งานล่าสุด')),
      { id: 'new', group: 'คำสั่ง', label: 'เริ่มงานใหม่', hint: mod + 'Alt+N', run: onNew },
      ...pages
        .filter(([id]) => pageAvailable(id))
        .map(([id, label]) => ({
          id: 'page-' + id,
          group: 'คำสั่ง',
          label,
          hint: HINTS[id],
          run: () => onPage(id),
        })),
      ...(onTour ? [{ id: 'tour', group: 'คำสั่ง', label: 'ดูทัวร์แนะนำอีกครั้ง', run: onTour }] : []),
      ...(
        [
          ['system', 'ธีมตามระบบ'],
          ['light', 'ธีมสว่าง'],
          ['dark', 'ธีมมืด'],
        ] as const
      ).map(([id, label]) => ({ id: 'theme-' + id, group: 'คำสั่ง', label, run: () => onTheme(id) })),
      ...data.skills
        .filter(
          (s) =>
            (!s.tenant_id || s.tenant_id === tenant) &&
            s.metadata.personal !== true &&
            !s.metadata.developerOnly &&
            !s.metadata.webUnsupported,
        )
        .map((s) => ({
          id: 'skill-' + s.id,
          group: 'Skill',
          label: 'ใช้ Skill: ' + s.title,
          hint: '/' + s.skill_key,
          run: () => onSkill(s),
        })),
      ...recent.slice(5, 50).map(task('งาน')),
    ];
    return list;
  }, [data, tenant, sessions]);
  const matches = useMemo(() => {
    const q = fold(query.replace(/^\//, ''));
    const found = q
      ? items.filter((i) => fold(i.label + ' ' + (i.hint || '') + ' ' + i.group).includes(q))
      : items;
    // The web keeps every conversation on the server: one more line searches all of them, not only titles.
    return query.trim() && pageAvailable('history')
      ? [
          ...found,
          {
            id: 'search-all',
            group: 'ค้นหา',
            label: `ค้น “${query.trim()}” ในบทสนทนาและร่างทั้งหมด`,
            run: () => onSearchAll(query.trim()),
          },
        ]
      : found;
  }, [items, query]);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const run = (item?: Item) => {
    if (!item) return;
    onClose();
    item.run();
  };
  let group = '';
  return (
    <div
      className="dialog-backdrop palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section role="dialog" aria-modal="true" aria-label="ค้นหางานและคำสั่ง" className="palette">
        <label className="palette-search">
          <Search size={16} />
          <input
            autoFocus
            placeholder="พิมพ์เพื่อค้นหางานหรือคำสั่ง…"
            aria-label="ค้นหางานและคำสั่ง"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, matches.length - 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              }
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                run(matches[active]);
              }
              if (e.key === 'Escape') onClose();
            }}
            role="combobox"
            aria-expanded={matches.length > 0}
            aria-controls="palette-list"
          />
        </label>
        {/* A listbox must hold options; with no match the list is a plain region and the message is announced. */}
        <div
          className="palette-list"
          id="palette-list"
          role={matches.length ? 'listbox' : undefined}
          ref={list}
        >
          {matches.map((item, index) => {
            const heading = item.group !== group ? (group = item.group) : '';
            return (
              <div key={item.id}>
                {heading && <div className="palette-group">{heading}</div>}
                <button
                  role="option"
                  aria-selected={index === active}
                  className={index === active ? 'active' : ''}
                  onMouseMove={() => setActive(index)}
                  onClick={() => run(item)}
                >
                  <span>{item.label}</span>
                  {item.hint && <small>{item.hint}</small>}
                </button>
              </div>
            );
          })}
          {!matches.length && (
            <p className="muted small palette-empty" role="status">
              ไม่พบงานหรือคำสั่งที่ตรงกัน
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
