// Fast unified search index across STeP's 22-teams/staff directory, registered non-restricted organization
// documents, authorized workspace files, and Skills. Respects workspace/owner authorization strictly.
import { performance } from 'node:perf_hooks';
import type { FileStore } from './files.ts';
import type { KnowledgeService } from './knowledge.ts';
import { GatewayError } from './runs.ts';
import type { SkillLibrary, SkillView } from './skills.ts';

export type DirectoryHit = {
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

export type DocumentHit = {
  kind: 'organization';
  id: string;
  title: string;
  heading?: string;
  snippet: string;
  score: number;
};

export type WorkspaceFileHit = {
  kind: 'file';
  id: string;
  name: string;
  workspaceId: string;
  score: number;
};

export type SkillHit = {
  kind: 'skill';
  id: string;
  skillKey: string;
  title: string;
  description: string;
  owner?: string;
  score: number;
};

export type UnifiedSearchResult = {
  query: string;
  ms: number;
  directory: DirectoryHit[];
  documents: DocumentHit[];
  files: WorkspaceFileHit[];
  skills: SkillHit[];
};

const wordSegmenter = new Intl.Segmenter('th', { granularity: 'word' });
const STOP_WORDS = new Set([
  'ของ',
  'ที่',
  'ใน',
  'และ',
  'หรือ',
  'ได้',
  'มี',
  'เป็น',
  'กับ',
  'ให้',
  'คือ',
  'อะไร',
  'ไหน',
  'ใคร',
  'ช่วย',
  'หา',
  'ค้น',
  'ค้นหา',
]);

export function tokenizeQuery(text: string): string[] {
  const raw = text.normalize('NFKC').trim().toLowerCase();
  if (!raw) return [];
  const tokens = new Set<string>();
  for (const part of raw.split(/[\s/|,:;()[\]{}]+/u)) {
    if (part.length >= 2 && !STOP_WORDS.has(part)) tokens.add(part);
  }
  for (const seg of wordSegmenter.segment(raw)) {
    if (seg.isWordLike && seg.segment.length >= 2 && !STOP_WORDS.has(seg.segment)) {
      tokens.add(seg.segment);
    }
  }
  return [...tokens];
}

function stripMarkdownCell(cell: string): string {
  return cell
    .replace(/<br\s*\/?>/gi, ' · ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseTeamsDirectoryMarkdown(content: string, docId = 'teams-directory'): DirectoryHit[] {
  const hits: DirectoryHit[] = [];
  let cluster = '';
  for (const line of content.split(/\r?\n/)) {
    const heading = /^##\s+(.+)$/.exec(line.trim());
    if (heading) {
      cluster = heading[1].trim();
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) continue;
    const cells = trimmed
      .slice(1, -1)
      .split('|')
      .map((c) => c.trim());
    if (cells.length < 3) continue;
    if (/^[-:\s]+$/.test(cells[0]) || /^ทีม$/i.test(stripMarkdownCell(cells[0]))) continue;
    const code = stripMarkdownCell(cells[0]);
    const nameParts = cells[1].split(/<br\s*\/?>/i).map((p) => stripMarkdownCell(p));
    const thaiName = nameParts[0] || code;
    const englishName = nameParts[1] || '';
    const responsibilities = stripMarkdownCell(cells[2] || '');
    const skillsCell = cells[3] || '';
    const skills = [...skillsCell.matchAll(/`([a-z0-9-]+)`/gi)].map((m) => m[1]);
    if (!code || code.length > 32) continue;
    hits.push({
      kind: 'team',
      id: `team:${code}`,
      code,
      title: `${code} · ${thaiName}`,
      ...(englishName ? { subtitle: englishName } : cluster ? { subtitle: cluster } : {}),
      description: responsibilities,
      skills,
      docId,
      score: 0,
    });
  }
  return hits;
}

export type IndexedSection = {
  docId: string;
  docTitle: string;
  heading: string;
  keywords: string[];
  text: string;
  lower: string;
  snippet: string;
};

type CachedKnowledgeIndex = {
  key: string;
  builtAt: number;
  directory: DirectoryHit[];
  sections: IndexedSection[];
};

const INDEX_TTL_MS = 30_000;

export function splitSections(
  docId: string,
  docTitle: string,
  keywords: string[],
  content: string,
): IndexedSection[] {
  const sections: IndexedSection[] = [];
  let currentHeading = '';
  let buffer: string[] = [];
  const flush = () => {
    const text = buffer.join('\n').trim();
    if (!text) return;
    const combined = `${docTitle}\n${currentHeading}\n${keywords.join(' ')}\n${text}`;
    sections.push({
      docId,
      docTitle,
      heading: currentHeading,
      keywords,
      text,
      lower: combined.toLowerCase(),
      snippet: text.replace(/\s+/g, ' ').slice(0, 160),
    });
    buffer = [];
  };
  for (const line of content.split(/\r?\n/)) {
    const h = /^(#{1,3})\s+(.+)$/.exec(line.trim());
    if (h) {
      flush();
      currentHeading = h[2].trim();
      continue;
    }
    buffer.push(line);
  }
  flush();
  return sections;
}

export function bestSnippet(text: string, tokens: string[], fallback: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return fallback;
  const lower = clean.toLowerCase();
  let earliest = -1;
  for (const token of tokens) {
    const idx = lower.indexOf(token);
    if (idx >= 0 && (earliest === -1 || idx < earliest)) earliest = idx;
  }
  if (earliest === -1) return clean.slice(0, 160);
  const start = Math.max(0, earliest - 40);
  const end = Math.min(clean.length, earliest + 120);
  return (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '');
}

export function scoreText(
  rawQuery: string,
  tokens: string[],
  fields: { primary: string; secondary?: string; acronyms?: string[] },
): number {
  const q = rawQuery.normalize('NFKC').trim().toLowerCase();
  if (!q) return 0;
  const primary = fields.primary.toLowerCase();
  const secondary = (fields.secondary || '').toLowerCase();
  const combined = `${primary} ${secondary}`;
  let score = 0;

  if (fields.acronyms?.some((a) => a.toLowerCase() === q)) score += 140;
  if (primary === q) score += 120;
  else if (primary.startsWith(q)) score += 90;
  else if (primary.includes(q)) score += 65;
  else if (secondary.includes(q)) score += 35;

  if (tokens.length > 0) {
    let matched = 0;
    for (const token of tokens) {
      if (fields.acronyms?.some((a) => a.toLowerCase() === token)) {
        score += 55;
        matched++;
      } else if (primary.includes(token)) {
        score += 30;
        matched++;
      } else if (combined.includes(token)) {
        score += 15;
        matched++;
      }
    }
    if (matched === tokens.length && tokens.length > 1) score += 30;
  }
  return score;
}

export class SearchService {
  private cache?: CachedKnowledgeIndex;
  private building?: Promise<CachedKnowledgeIndex>;
  private readonly now: () => number;

  constructor(
    private readonly options: {
      knowledge: KnowledgeService;
      skills?: SkillLibrary;
      files?: FileStore;
      directoryMembers?: () => Promise<{ id: string; name: string; team?: string }[]>;
      now?: () => number;
    },
  ) {
    this.now = options.now ?? Date.now;
  }

  private async index(): Promise<CachedKnowledgeIndex> {
    const overview = await this.options.knowledge.list();
    const key = `${overview.status.packVersion ?? ''}:${overview.status.documentCount}:${overview.documents.length}:${overview.status.installedAt ?? overview.status.publishedAt ?? ''}`;
    if (this.cache && this.cache.key === key && this.now() - this.cache.builtAt < INDEX_TTL_MS) {
      return this.cache;
    }
    if (this.building) return this.building;

    this.building = (async () => {
      const directory: DirectoryHit[] = [];
      const sections: IndexedSection[] = [];
      for (const doc of overview.documents) {
        if (!doc.path || doc.status === 'unregistered') continue;
        const detail = await this.options.knowledge.read(doc.id).catch(() => null);
        if (!detail) continue;
        if (doc.id === 'teams-directory' || doc.path.endsWith('/teams.md')) {
          directory.push(...parseTeamsDirectoryMarkdown(detail.content, doc.id));
        }
        sections.push(...splitSections(doc.id, doc.title, doc.keywords ?? [], detail.content));
      }
      const next: CachedKnowledgeIndex = { key, builtAt: this.now(), directory, sections };
      this.cache = next;
      return next;
    })();

    try {
      return await this.building;
    } finally {
      this.building = undefined;
    }
  }

  async query(
    actor: string,
    rawQuery: string,
    options: { workspaceId?: string; limit?: number } = {},
  ): Promise<UnifiedSearchResult> {
    const started = performance.now();
    const q = rawQuery.normalize('NFKC').trim();
    if (!q || q.length > 200) throw new GatewayError('INVALID_INPUT');
    const limit = Math.min(30, Math.max(1, options.limit ?? 8));
    const tokens = tokenizeQuery(q);

    const [idx, skillList, memberList, workspaceFiles] = await Promise.all([
      this.index(),
      this.options.skills ? this.options.skills.list() : Promise.resolve([] as SkillView[]),
      this.options.directoryMembers ? this.options.directoryMembers().catch(() => []) : Promise.resolve([]),
      options.workspaceId && this.options.files
        ? this.options.files.list(actor, options.workspaceId).catch(() => [])
        : Promise.resolve([]),
    ]);

    const directory: DirectoryHit[] = [];
    for (const team of idx.directory) {
      const score = scoreText(q, tokens, {
        primary: `${team.code ?? ''} ${team.title} ${team.subtitle ?? ''}`,
        secondary: `${team.description} ${team.skills.join(' ')}`,
        acronyms: team.code ? [team.code] : undefined,
      });
      if (score > 0) directory.push({ ...team, score });
    }
    for (const member of memberList) {
      const score = scoreText(q, tokens, {
        primary: member.name,
        secondary: member.team || '',
        acronyms: member.team ? [member.team] : undefined,
      });
      if (score > 0) {
        directory.push({
          kind: 'staff',
          id: `staff:${member.id}`,
          ...(member.team ? { code: member.team.toUpperCase() } : {}),
          title: member.name,
          ...(member.team ? { subtitle: `ทีม ${member.team.toUpperCase()}` } : {}),
          description: member.team ? `สมาชิกทีม ${member.team.toUpperCase()}` : 'บุคลากร STeP',
          skills: [],
          score,
        });
      }
    }
    directory.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

    const bestDocById = new Map<string, DocumentHit>();
    for (const sec of idx.sections) {
      const score = scoreText(q, tokens, {
        primary: `${sec.docTitle} ${sec.heading}`,
        secondary: `${sec.keywords.join(' ')} ${sec.text}`,
        acronyms: sec.keywords,
      });
      if (score <= 0) continue;
      const existing = bestDocById.get(sec.docId);
      if (!existing || score > existing.score) {
        bestDocById.set(sec.docId, {
          kind: 'organization',
          id: sec.docId,
          title: sec.docTitle,
          ...(sec.heading ? { heading: sec.heading } : {}),
          snippet: bestSnippet(sec.text, tokens.length ? tokens : [q.toLowerCase()], sec.snippet),
          score,
        });
      }
    }
    const documents = [...bestDocById.values()].sort(
      (a, b) => b.score - a.score || a.title.localeCompare(b.title),
    );

    const files: WorkspaceFileHit[] = [];
    for (const file of workspaceFiles) {
      const score = scoreText(q, tokens, { primary: file.name });
      if (score > 0) {
        files.push({
          kind: 'file',
          id: file.name,
          name: file.name,
          workspaceId: options.workspaceId!,
          score,
        });
      }
    }
    files.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

    const skills: SkillHit[] = [];
    for (const skill of skillList) {
      if (skill.metadata.developerOnly || skill.metadata.webUnsupported) continue;
      const owner = typeof skill.metadata.owner === 'string' ? skill.metadata.owner : '';
      const teams = Array.isArray(skill.metadata.teams) ? skill.metadata.teams.map(String) : [];
      const triggers = Array.isArray(skill.metadata.triggers) ? skill.metadata.triggers.map(String) : [];
      const score = scoreText(q, tokens, {
        primary: `${skill.title} ${skill.skill_key}`,
        secondary: `${skill.description} ${owner} ${teams.join(' ')} ${triggers.join(' ')}`,
        acronyms: [skill.skill_key, ...(owner ? [owner] : []), ...teams],
      });
      if (score > 0) {
        skills.push({
          kind: 'skill',
          id: skill.id,
          skillKey: skill.skill_key,
          title: skill.title,
          description: skill.description,
          ...(owner ? { owner } : {}),
          score,
        });
      }
    }
    skills.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

    return {
      query: q,
      ms: Math.round((performance.now() - started) * 100) / 100,
      directory: directory.slice(0, limit),
      documents: documents.slice(0, limit),
      files: files.slice(0, limit),
      skills: skills.slice(0, limit),
    };
  }
}
