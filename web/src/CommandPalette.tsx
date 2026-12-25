import { useEffect, useMemo, useRef, useState } from 'react';
import type { Conversation, Skill, Snapshot } from '../../packages/harness-core/src/contracts.ts';
import type { Host } from './host.ts';
import { Search } from './icons.tsx';
import { STATUS_TEXT, tools, unused } from './Sidebar.tsx';
import { pageAvailable } from './gateway.ts';
import { mod } from './TitleBar.tsx';
import type { Theme } from './ThemeSelect.tsx';
import type { Page } from './routes.ts';

type CategoryFilter = 'all' | 'directory' | 'documents' | 'files' | 'skills' | 'sessions';

type ServerDirectoryHit = {
  kind: 'team' | 'staff';
  id: string;
  code?: string;
  title: string;
  subtitle?: string;
  description: string;
  skills: string[];
  docId?: string;
  score: number;
};

type ServerDocumentHit = {
  kind: 'organization';
  id: string;
  title: string;
  heading?: string;
  snippet: string;
  score: number;
};

type ServerFileHit = {
  kind: 'file';
  id: string;
  name: string;
  workspaceId: string;
  score: number;
};

type ServerSkillHit = {
  kind: 'skill';
  id: string;
  skillKey: string;
  title: string;
  description: string;
  owner?: string;
  score: number;
};

type ServerSearchResult = {
  query: string;
  ms: number;
  directory: ServerDirectoryHit[];
  documents: ServerDocumentHit[];
  files: ServerFileHit[];
  skills: ServerSkillHit[];
};

type Item = {
  id: string;
  category: Exclude<CategoryFilter, 'all'> | 'commands';
  group: string;
  label: string;
  hint?: string;
  snippet?: string;
  run: () => void;
};

const FILTERS: { id: CategoryFilter; label: string }[] = [
  { id: 'all', label: 'ทั้งหมด' },
  { id: 'directory', label: 'รายชื่อ/ทีม' },
  { id: 'documents', label: 'เอกสาร' },
  { id: 'files', label: 'ไฟล์' },
  { id: 'skills', label: 'Skill' },
  { id: 'sessions', label: 'งาน' },
];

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
 * Desktop's command bar with live Gateway unified search: STeP teams/staff directory, registered org documents,
 * authorized workspace files, ranked Skills, latest tasks, and quick commands.
 */
export function CommandPalette({
  data,
  tenant,
  sessions,
  host,
  workspaceId,
  onClose,
  onNew,
  onTheme,
  onSearchAll,
  onTour,
  onWhatsNew,
  onPage,
  onSkill,
  onSession,
  onOpenDocument,
  onAskPrompt,
}: {
  data: Snapshot;
  tenant: string;
  sessions: Conversation[];
  host?: Host;
  workspaceId?: string;
  onClose: () => void;
  onNew: () => void;
  onTheme: (theme: Theme) => void;
  onSearchAll: (query: string) => void;
  /** Replays the first-time tour, where this app keeps one (Desktop: "ดูทัวร์แนะนำอีกครั้ง"). */
  onTour?: () => void;
  onWhatsNew?: () => void;
  onPage: (page: string) => void;
  onSkill: (skill: Skill) => void;
  onSession: (session: Conversation) => void;
  onOpenDocument?: (doc: { title: string; body: string }) => void;
  onAskPrompt?: (prompt: string) => void;
}) {
  const [query, setQuery] = useState(''),
    [category, setCategory] = useState<CategoryFilter>('all'),
    [active, setActive] = useState(0),
    [remote, setRemote] = useState<ServerSearchResult | null>(null),
    [searching, setSearching] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);

  const visibleSkills = useMemo(
    () =>
      data.skills.filter(
        (s) =>
          (!s.tenant_id || s.tenant_id === tenant) &&
          s.metadata.personal !== true &&
          !s.metadata.developerOnly &&
          !s.metadata.webUnsupported,
      ),
    [data.skills, tenant],
  );

  useEffect(() => {
    const trimmed = query.trim();
    if (!host || host.demo || trimmed.length < 2) {
      requestSeq.current++;
      setRemote(null);
      setSearching(false);
      return;
    }
    const seq = ++requestSeq.current;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void host
        .call<ServerSearchResult>('search.query', {
          q: trimmed,
          ...(workspaceId ? { workspaceId } : {}),
          limit: 8,
        })
        .then((res) => {
          if (requestSeq.current === seq) setRemote(res);
        })
        .catch(() => {
          if (requestSeq.current === seq) setRemote(null);
        })
        .finally(() => {
          if (requestSeq.current === seq) setSearching(false);
        });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [host, query, workspaceId]);

  const items = useMemo(() => {
    const recent = sessions.filter((s) => !unused(s));
    const task =
      (group: string) =>
      (s: Conversation): Item => ({
        id: 'session-' + s.id,
        category: 'sessions',
        group,
        label: s.title,
        hint: s.status
          ? STATUS_TEXT[s.status]
          : s.visibility === 'workspace'
            ? 'แชร์ใน workspace'
            : undefined,
        run: () => onSession(s),
      });
    const pages: [Page, string][] = [
      ...tools.map((t): [Page, string] => [t.id, t.label]),
      ['settings', 'การตั้งค่า'],
      ['help', 'คู่มือและความสามารถ'],
    ];
    const localList: Item[] = [
      ...recent.slice(0, 5).map(task('งานล่าสุด')),
      {
        id: 'new',
        category: 'commands',
        group: 'คำสั่ง',
        label: 'เริ่มงานใหม่',
        hint: mod + 'Alt+N',
        run: onNew,
      },
      ...pages
        .filter(([id]) => pageAvailable(id))
        .map(([id, label]): Item => ({
          id: 'page-' + id,
          category: 'commands',
          group: 'คำสั่ง',
          label,
          hint: HINTS[id],
          run: () => onPage(id),
        })),
      ...(onTour
        ? [
            {
              id: 'tour',
              category: 'commands' as const,
              group: 'คำสั่ง',
              label: 'ดูทัวร์แนะนำอีกครั้ง',
              run: onTour,
            },
          ]
        : []),
      ...(onWhatsNew
        ? [
            {
              id: 'whats-new',
              category: 'commands' as const,
              group: 'คำสั่ง',
              label: 'มีอะไรใหม่',
              run: onWhatsNew,
            },
          ]
        : []),
      ...(
        [
          ['system', 'ธีมตามระบบ'],
          ['light', 'ธีมสว่าง'],
          ['dark', 'ธีมมืด'],
        ] as const
      ).map(([id, label]): Item => ({
        id: 'theme-' + id,
        category: 'commands',
        group: 'คำสั่ง',
        label,
        run: () => onTheme(id),
      })),
      ...visibleSkills.map((s): Item => ({
        id: 'skill-' + s.id,
        category: 'skills',
        group: 'Skill',
        label: 'ใช้ Skill: ' + s.title,
        hint: '/' + s.skill_key,
        run: () => onSkill(s),
      })),
      ...recent.slice(5, 50).map(task('งาน')),
    ];
    return localList;
  }, [sessions, visibleSkills, onNew, onPage, onTour, onWhatsNew, onTheme, onSkill, onSession]);

  const remoteItems = useMemo(() => {
    if (!remote) return [] as Item[];
    const skillMap = new Map(visibleSkills.map((s) => [s.skill_key, s]));
    const out: Item[] = [];

    for (const hit of remote.directory) {
      out.push({
        id: 'dir-' + hit.id,
        category: 'directory',
        group: 'รายชื่อ / ทีม STeP',
        label: hit.title,
        hint: hit.code || (hit.kind === 'team' ? 'ทีม' : 'บุคลากร'),
        snippet: [hit.subtitle, hit.description, hit.skills.length ? `Skill: ${hit.skills.join(', ')}` : '']
          .filter(Boolean)
          .join(' · '),
        run: () => {
          if (hit.docId && onOpenDocument && host && !host.demo) {
            void host
              .call<{ document?: { title: string; content: string } }>('knowledge.read', { id: hit.docId })
              .then((res) => {
                if (res?.document) onOpenDocument({ title: hit.title, body: res.document.content });
                else onAskPrompt?.(`สรุปบทบาทและข้อมูลติดต่อของ ${hit.title}`);
              })
              .catch(() => onAskPrompt?.(`สรุปบทบาทและข้อมูลติดต่อของ ${hit.title}`));
            return;
          }
          onAskPrompt?.(`สรุปบทบาทและข้อมูลติดต่อของ ${hit.title}`);
        },
      });
    }

    for (const doc of remote.documents) {
      out.push({
        id: 'doc-' + doc.id,
        category: 'documents',
        group: 'เอกสารองค์กร',
        label: doc.title,
        hint: doc.heading || doc.id,
        snippet: doc.snippet,
        run: () => {
          if (onOpenDocument && host && !host.demo) {
            void host
              .call<{ document?: { title: string; content: string } }>('knowledge.read', { id: doc.id })
              .then((res) => {
                if (res?.document) onOpenDocument({ title: res.document.title, body: res.document.content });
                else onAskPrompt?.(`สรุปสาระสำคัญของเอกสาร ${doc.title}`);
              })
              .catch(() => onAskPrompt?.(`สรุปสาระสำคัญของเอกสาร ${doc.title}`));
            return;
          }
          onAskPrompt?.(`สรุปสาระสำคัญของเอกสาร ${doc.title}`);
        },
      });
    }

    for (const file of remote.files) {
      out.push({
        id: 'file-' + file.workspaceId + '-' + file.id,
        category: 'files',
        group: 'ไฟล์ใน Workspace',
        label: file.name,
        hint: 'ไฟล์',
        run: () => {
          if (onAskPrompt) onAskPrompt(`อ่านและสรุปไฟล์ ${file.name}`);
          else onPage('files');
        },
      });
    }

    for (const sHit of remote.skills) {
      const target = skillMap.get(sHit.skillKey);
      if (!target) continue;
      out.push({
        id: 'ranked-skill-' + target.id,
        category: 'skills',
        group: 'Skill แนะนำ',
        label: target.title,
        hint: sHit.owner ? `${sHit.owner} · /${target.skill_key}` : '/' + target.skill_key,
        snippet: sHit.description,
        run: () => onSkill(target),
      });
    }

    return out;
  }, [remote, visibleSkills, host, onOpenDocument, onAskPrompt, onPage, onSkill]);

  const matches = useMemo(() => {
    const q = fold(query.replace(/^\//, ''));
    const rankedSkillIds = new Set(
      remoteItems
        .filter((i) => i.id.startsWith('ranked-skill-'))
        .map((i) => i.id.replace('ranked-skill-', '')),
    );
    const filteredLocal = items.filter((item) => {
      if (item.category === 'skills' && rankedSkillIds.has(item.id.replace('skill-', ''))) return false;
      if (category !== 'all' && item.category !== category) return false;
      if (!q) return true;
      return fold(item.label + ' ' + (item.hint || '') + ' ' + item.group).includes(q);
    });
    const filteredRemote = remoteItems.filter((item) => category === 'all' || item.category === category);
    const combined = [...filteredRemote, ...filteredLocal];

    // The web keeps every conversation on the server: one more line searches all of them, not only titles.
    return query.trim() && (category === 'all' || category === 'sessions') && pageAvailable('history')
      ? [
          ...combined,
          {
            id: 'search-all',
            category: 'sessions' as const,
            group: 'ค้นหาเพิ่มเติม',
            label: `ค้น “${query.trim()}” ในบทสนทนาและร่างทั้งหมด`,
            run: () => onSearchAll(query.trim()),
          },
        ]
      : combined;
  }, [items, remoteItems, query, category, onSearchAll]);

  useEffect(() => setActive(0), [query, category, remote]);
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
            placeholder="ค้นหาชื่อทีม (เช่น AFP, GA) เอกสาร ไฟล์ Skill หรืองาน…"
            aria-label="ค้นหางานและคำสั่ง"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, Math.max(0, matches.length - 1)));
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
          {remote && !searching && (
            <small className="palette-timing" aria-label="เวลาค้นหา">
              {remote.ms} ms
            </small>
          )}
          {searching && <small className="palette-timing">กำลังค้นหา…</small>}
        </label>
        <div className="palette-filters" role="tablist" aria-label="หมวดการค้นหา">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={category === f.id}
              className={'palette-filter' + (category === f.id ? ' active' : '')}
              onClick={() => setCategory(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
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
                  <div className="palette-item-main">
                    <span>{item.label}</span>
                    {item.snippet && <p className="palette-snippet">{item.snippet}</p>}
                  </div>
                  {item.hint && <small>{item.hint}</small>}
                </button>
              </div>
            );
          })}
          {!matches.length && (
            <p className="muted palette-empty" role="status">
              ไม่พบรายการที่ตรงกับคำค้นในหมวดนี้
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
