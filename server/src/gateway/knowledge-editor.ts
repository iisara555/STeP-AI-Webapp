// Organization knowledge kept on this server and edited by administrators from the web, instead of through the public
// Harness repository. Every publish is a new numbered version under <dataRoot>/knowledge-org/versions/<n>/ holding a
// complete Knowledge Pack (manifest/documents.yaml, docs/knowledge/*.md and a SHA-256 manifest in Desktop's format), and
// is installed as the active Knowledge Pack overlay the Gateway and every Workspace runtime already read
// (<dataRoot>/knowledge-pack/current). Versions are never changed afterwards; going back publishes an older one again.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import {
  buildKnowledgePackManifest,
  parseDocumentsYaml,
  readableCatalogFromYaml,
} from '../../../harness/desktop/electron/knowledge-pack.ts';
import { GatewayError } from './runs.ts';

export const KNOWLEDGE_LIMITS = {
  titleChars: 200,
  keywords: 20,
  keywordChars: 60,
  /** Desktop's Knowledge Pack refuses a file above 512 KB. */
  contentBytes: 512 * 1024,
  noteChars: 200,
};
const MANIFEST_FILE = 'knowledge-pack-manifest.json';
const VERSION_FILE = 'version.json';
const EDITABLE_PATH = /^docs\/knowledge\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.md$/;
const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const SAFE_OWNER = /^[a-z][a-z0-9-]{0,30}$/;

export type KnowledgeVersion = {
  version: number;
  publishedAt: string;
  /** Administrator's email, or "system" for the snapshot taken before the first web edit. */
  by: string;
  note: string;
  documentCount: number;
};

export type KnowledgeSource = {
  id: string;
  title: string;
  keywords: string[];
  owner: string;
  content: string;
};

export type KnowledgeInput = {
  title: string;
  keywords: string[];
  owner?: string;
  content: string;
};

export type PrivacyCheck = (text: string) => { action: string; findings?: { type: string }[] };

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/** One line of YAML the Harness parser reads back as typed: double quotes, no line breaks, no inner double quotes. */
function scalar(text: string) {
  return (
    '"' +
    text
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/"/g, '”')
      .replace(/\\/g, '/')
      .trim() +
    '"'
  );
}

/** Title and keywords as the documents.yaml parser will read them: single line, keywords without list syntax. */
export function cleanInput(input: KnowledgeInput): KnowledgeInput {
  const title = input.title.replace(/\s+/g, ' ').trim();
  if (!title || title.length > KNOWLEDGE_LIMITS.titleChars) throw new GatewayError('KNOWLEDGE_INVALID');
  const keywords = [
    ...new Set(
      input.keywords
        .map((word) =>
          word
            .replace(/[,[\]"'“”\r\n\t]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim(),
        )
        .filter(Boolean),
    ),
  ];
  if (
    keywords.length > KNOWLEDGE_LIMITS.keywords ||
    keywords.some((k) => k.length > KNOWLEDGE_LIMITS.keywordChars)
  )
    throw new GatewayError('KNOWLEDGE_INVALID');
  const content = input.content.replace(/\r\n/g, '\n').trim() + '\n';
  if (content.trim().length === 0 || Buffer.byteLength(content) > KNOWLEDGE_LIMITS.contentBytes)
    throw new GatewayError('KNOWLEDGE_INVALID');
  const owner = input.owner?.trim().toLowerCase();
  if (owner !== undefined && owner !== '' && !SAFE_OWNER.test(owner))
    throw new GatewayError('KNOWLEDGE_INVALID');
  return { title, keywords, content, ...(owner ? { owner } : {}) };
}

type Block = { start: number; end: number };

/** Lines of one `  <id>:` entry under `documents:`, up to the next entry or the end of the file. */
function blockOf(lines: string[], id: string): Block | undefined {
  const start = lines.findIndex((line) => line === `  ${id}:`);
  if (start < 0) return undefined;
  let end = start + 1;
  while (end < lines.length && !/^ {2}[a-z0-9_-]+:\s*$/i.test(lines[end]) && !/^\S/.test(lines[end])) end++;
  // Blank lines and comments for the next entry stay with the next entry.
  while (end > start + 1 && /^\s*(#.*)?$/.test(lines[end - 1])) end--;
  return { start, end };
}

/** Sets `    <field>: <value>` inside an entry, after `after` when the field is new. */
function setField(lines: string[], block: Block, field: string, value: string, after = 'title') {
  for (let i = block.start + 1; i < block.end; i++) {
    if (lines[i].startsWith(`    ${field}:`)) {
      lines[i] = `    ${field}: ${value}`;
      return;
    }
  }
  let at = block.start + 1;
  for (let i = block.start + 1; i < block.end; i++) if (lines[i].startsWith(`    ${after}:`)) at = i + 1;
  lines.splice(at, 0, `    ${field}: ${value}`);
  block.end++;
}

const keywordList = (keywords: string[]) => `[${keywords.map(scalar).join(', ')}]`;

export class KnowledgeEditor {
  private readonly root: string;
  private readonly packDir: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly options: {
      dataRoot: string;
      /** The folder the knowledge is read from right now: the active pack or the pinned Harness. */
      activeRoot: () => string;
      now?: () => number;
    },
  ) {
    this.root = join(resolve(options.dataRoot), 'knowledge-org');
    this.packDir = join(resolve(options.dataRoot), 'knowledge-pack');
  }

  private now() {
    return (this.options.now ?? Date.now)();
  }

  private versionsDir() {
    return join(this.root, 'versions');
  }

  private versionDir(version: number) {
    return join(this.versionsDir(), String(version).padStart(4, '0'));
  }

  /** One change at a time: a second publish waits for the first, so version numbers never collide. */
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => {});
    return next;
  }

  private async versionNumbers(): Promise<number[]> {
    const names = await readdir(this.versionsDir()).catch(() => [] as string[]);
    return names
      .filter((name) => /^\d{4,}$/.test(name))
      .map(Number)
      .sort((a, b) => a - b);
  }

  /** True once knowledge is managed here: the GitHub Knowledge Pack refresh would then overwrite web edits. */
  async managed(): Promise<boolean> {
    return (await this.versionNumbers()).length > 0;
  }

  async current(): Promise<number | undefined> {
    try {
      const meta = JSON.parse(await readFile(join(this.packDir, 'current', 'pack-meta.json'), 'utf8'));
      const match = /^org-(\d+)$/.exec(String(meta?.packVersion ?? ''));
      return match ? Number(match[1]) : undefined;
    } catch {
      return undefined;
    }
  }

  async history(limit = 50): Promise<{ current?: number; versions: KnowledgeVersion[] }> {
    const numbers = (await this.versionNumbers()).reverse().slice(0, limit);
    const versions = await Promise.all(
      numbers.map(async (n) => {
        try {
          return JSON.parse(
            await readFile(join(this.versionDir(n), VERSION_FILE), 'utf8'),
          ) as KnowledgeVersion;
        } catch {
          return undefined;
        }
      }),
    );
    const current = await this.current();
    return { ...(current ? { current } : {}), versions: versions.filter((v) => v !== undefined) };
  }

  /** The base every new version starts from: the latest version here, else whatever knowledge is active now. */
  private async baseRoot(): Promise<string> {
    const numbers = await this.versionNumbers();
    return numbers.length ? this.versionDir(numbers[numbers.length - 1]) : this.options.activeRoot();
  }

  private async readFileInside(base: string, rel: string) {
    if (!EDITABLE_PATH.test(rel)) throw new GatewayError('KNOWLEDGE_NOT_EDITABLE');
    const full = resolve(base, rel);
    const check = relative(base, full);
    if (check.startsWith('..') || isAbsolute(check)) throw new GatewayError('KNOWLEDGE_NOT_EDITABLE');
    const info = await lstat(full).catch(() => undefined);
    if (!info?.isFile()) throw new GatewayError('KNOWLEDGE_NOT_FOUND');
    return readFile(full, 'utf8');
  }

  /** What the edit form starts from: the text and fields of one document that lives in docs/knowledge/. */
  async source(id: string): Promise<KnowledgeSource> {
    if (!SAFE_ID.test(id)) throw new GatewayError('KNOWLEDGE_NOT_FOUND');
    const base = await this.baseRoot();
    const yaml = await readFile(join(base, 'manifest', 'documents.yaml'), 'utf8');
    const entry = readableCatalogFromYaml(yaml).find((e) => e.id === id);
    if (!entry) throw new GatewayError('KNOWLEDGE_NOT_FOUND');
    if (!EDITABLE_PATH.test(entry.path)) throw new GatewayError('KNOWLEDGE_NOT_EDITABLE');
    const raw = parseDocumentsYaml(yaml).find((e) => e.id === id) as { owner?: string } | undefined;
    return {
      id,
      title: entry.title,
      keywords: entry.keywords ?? [],
      owner: raw?.owner ?? '',
      content: await this.readFileInside(base, entry.path),
    };
  }

  /** Adds a document (no id) or replaces one; publishes a new version and makes it active at once. */
  save(id: string | undefined, input: KnowledgeInput, by: string, note = '') {
    const clean = cleanInput(input);
    return this.serial(() =>
      this.publish(
        by,
        note || (id ? `แก้ไข ${clean.title}` : `เพิ่ม ${clean.title}`),
        async (stage, lines) => {
          const today = new Date(this.now()).toISOString().slice(0, 10);
          if (id) {
            if (!SAFE_ID.test(id)) throw new GatewayError('KNOWLEDGE_NOT_FOUND');
            const block = blockOf(lines, id);
            const entry = readableCatalogFromYaml(lines.join('\n')).find((e) => e.id === id);
            if (!block || !entry) throw new GatewayError('KNOWLEDGE_NOT_FOUND');
            if (!EDITABLE_PATH.test(entry.path)) throw new GatewayError('KNOWLEDGE_NOT_EDITABLE');
            setField(lines, block, 'title', scalar(clean.title));
            setField(lines, block, 'keywords', keywordList(clean.keywords));
            if (clean.owner) setField(lines, block, 'owner', clean.owner, 'path');
            setField(lines, block, 'updatedOnWeb', scalar(today), 'status');
            await writeFile(join(stage, entry.path), clean.content, { mode: 0o600 });
            return;
          }
          const existing = new Set(parseDocumentsYaml(lines.join('\n')).map((e) => e.id));
          let newId: string;
          do newId = `org-${today.replace(/-/g, '')}-${randomBytes(3).toString('hex')}`;
          while (existing.has(newId));
          const path = `docs/knowledge/${newId}.md`;
          while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
          lines.push(
            '',
            `  ${newId}:`,
            `    title: ${scalar(clean.title)}`,
            `    keywords: ${keywordList(clean.keywords)}`,
            `    path: ${path}`,
            ...(clean.owner ? [`    owner: ${clean.owner}`] : []),
            '    type: organization-reference',
            '    sourceLevel: organization-reference',
            '    authority: owner-confirmed-reference',
            `    verification: web-admin-${today}`,
            '    status: active-reference',
            `    confirmedDate: ${scalar(today)}`,
            '    confirmedBy: "ผู้ดูแลระบบเผยแพร่จากหน้าเว็บ"',
            '    sensitivity: internal',
            '',
          );
          await mkdir(join(stage, 'docs', 'knowledge'), { recursive: true, mode: 0o700 });
          await writeFile(join(stage, path), clean.content, { mode: 0o600, flag: 'wx' });
        },
      ),
    );
  }

  /** Stops using a document: its entry stays, marked withdrawn, so going back to an older version brings it back. */
  withdraw(id: string, by: string) {
    return this.serial(() =>
      this.publish(by, '', async (_stage, lines) => {
        if (!SAFE_ID.test(id)) throw new GatewayError('KNOWLEDGE_NOT_FOUND');
        const block = blockOf(lines, id);
        const entry = readableCatalogFromYaml(lines.join('\n')).find((e) => e.id === id);
        if (!block || !entry) throw new GatewayError('KNOWLEDGE_NOT_FOUND');
        if (!EDITABLE_PATH.test(entry.path)) throw new GatewayError('KNOWLEDGE_NOT_EDITABLE');
        setField(lines, block, 'status', 'withdrawn', 'path');
        setField(
          lines,
          block,
          'updatedOnWeb',
          scalar(new Date(this.now()).toISOString().slice(0, 10)),
          'status',
        );
        return `เลิกใช้ ${entry.title}`;
      }),
    );
  }

  /** Publishes an older version's content again as the newest version. */
  restore(version: number, by: string) {
    return this.serial(async () => {
      if (!(await this.versionNumbers()).includes(version))
        throw new GatewayError('KNOWLEDGE_VERSION_NOT_FOUND');
      return this.publish(by, `ย้อนไปใช้รุ่น ${version}`, async () => {}, this.versionDir(version));
    });
  }

  /**
   * Brings in what the pinned Harness changed since knowledge started being managed here. Once a version exists, the
   * Gateway reads only that version, so a document the Harness updated later (hr-service-channels on 2026-12-13) was
   * never seen on the web. Every entry the Harness has takes its entry and file from the Harness, except one an
   * administrator changed here: edited or withdrawn on the web (`updatedOnWeb`), or added here (not in the Harness).
   * Those are kept as they are. Publishes a new version only when something differs; returns the changed paths.
   */
  followHarness(harnessRoot: string) {
    return this.serial(async () => {
      if (!(await this.managed())) return undefined;
      const base = await this.baseRoot();
      const baseYaml = (await readFile(join(base, 'manifest', 'documents.yaml'), 'utf8')).replace(
        /\r\n/g,
        '\n',
      );
      const harnessYaml = (await readFile(join(harnessRoot, 'manifest', 'documents.yaml'), 'utf8')).replace(
        /\r\n/g,
        '\n',
      );
      const baseLines = baseYaml.split('\n');
      const lines = harnessYaml.split('\n');
      const inHarness = new Set(parseDocumentsYaml(harnessYaml).map((e) => e.id));
      const kept = parseDocumentsYaml(baseYaml).filter((e) => {
        const block = blockOf(baseLines, e.id);
        const edited =
          block && baseLines.slice(block.start, block.end).some((l) => l.startsWith('    updatedOnWeb:'));
        return edited || !inHarness.has(e.id);
      });
      for (const entry of kept) {
        const from = blockOf(baseLines, entry.id)!;
        const block = baseLines.slice(from.start, from.end);
        const to = blockOf(lines, entry.id);
        if (to) lines.splice(to.start, to.end - to.start, ...block);
        else {
          while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
          lines.push('', ...block, '');
        }
      }
      const stage = join(this.root, `stage-${randomUUID()}`);
      try {
        await this.copyPack(harnessRoot, stage);
        const merged = lines.join('\n');
        await writeFile(join(stage, 'manifest', 'documents.yaml'), merged, { mode: 0o600 });
        for (const entry of kept) {
          if (!EDITABLE_PATH.test(entry.path)) continue;
          const text = await readFile(resolve(base, entry.path)).catch(() => undefined);
          if (!text) continue;
          await mkdir(resolve(stage, entry.path, '..'), { recursive: true, mode: 0o700 });
          await writeFile(join(stage, entry.path), text, { mode: 0o600 });
        }
        const paths = new Set(
          parseDocumentsYaml(merged)
            .map((e) => e.path)
            .concat(parseDocumentsYaml(baseYaml).map((e) => e.path))
            .filter((p) => EDITABLE_PATH.test(p)),
        );
        const changed: string[] = [];
        for (const rel of [...paths].sort()) {
          const [now, before] = await Promise.all([
            readFile(join(stage, rel), 'utf8').catch(() => ''),
            readFile(resolve(base, rel), 'utf8').catch(() => ''),
          ]);
          if (now.replace(/\r\n/g, '\n') !== before.replace(/\r\n/g, '\n')) changed.push(rel);
        }
        if (!changed.length && merged === baseYaml) return undefined;
        const names = changed.map((p) => p.replace(/^docs\/knowledge\//, '').replace(/\.md$/, ''));
        const note = names.length
          ? `อัปเดตจาก Harness: ${names.join(', ')}`
          : 'อัปเดตรายการเอกสารจาก Harness';
        const stored = await this.store(stage, 'system', note.slice(0, KNOWLEDGE_LIMITS.noteChars));
        return { ...stored, changed };
      } finally {
        await rm(stage, { recursive: true, force: true }).catch(() => {});
      }
    });
  }

  /**
   * Copies the base into a staging folder, applies `change` to documents.yaml and the files, verifies the result with
   * Desktop's own manifest builder, then stores it as the next version and installs it. Nothing is installed when any
   * step fails. The first web change also stores the knowledge it started from, so it can always be restored.
   */
  private async publish(
    by: string,
    note: string,
    change: (stage: string, lines: string[]) => Promise<string | void>,
    baseOverride?: string,
  ): Promise<{ version: number; documentCount: number }> {
    await mkdir(this.versionsDir(), { recursive: true, mode: 0o700 });
    if (!(await this.managed()))
      await this.store(this.options.activeRoot(), 'system', 'ฉบับตั้งต้นก่อนแก้จากเว็บ');
    const base = baseOverride ?? (await this.baseRoot());
    const stage = join(this.root, `stage-${randomUUID()}`);
    try {
      await this.copyPack(base, stage);
      const yamlFile = join(stage, 'manifest', 'documents.yaml');
      const lines = (await readFile(yamlFile, 'utf8')).replace(/\r\n/g, '\n').split('\n');
      const changed = await change(stage, lines);
      await writeFile(yamlFile, lines.join('\n'), { mode: 0o600 });
      const stored = await this.store(stage, by, (changed || note).slice(0, KNOWLEDGE_LIMITS.noteChars));
      return stored;
    } finally {
      await rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Copies documents.yaml and every readable docs/knowledge file of a pack folder (or the Harness) into `dest`. */
  private async copyPack(from: string, dest: string) {
    const yaml = await readFile(join(from, 'manifest', 'documents.yaml'));
    await mkdir(join(dest, 'manifest'), { recursive: true, mode: 0o700 });
    await writeFile(join(dest, 'manifest', 'documents.yaml'), yaml, { mode: 0o600 });
    const paths = new Set(
      readableCatalogFromYaml(yaml.toString('utf8'))
        .map((e) => e.path)
        .filter((p) => EDITABLE_PATH.test(p)),
    );
    // Withdrawn documents keep their file, so a later version can use them again without the text being lost.
    for (const e of parseDocumentsYaml(yaml.toString('utf8')))
      if (EDITABLE_PATH.test(e.path) && e.status === 'withdrawn') paths.add(e.path);
    for (const rel of paths) {
      const source = resolve(from, rel);
      const check = relative(from, source);
      if (check.startsWith('..') || isAbsolute(check)) continue;
      const info = await lstat(source).catch(() => undefined);
      if (!info?.isFile()) continue;
      const target = join(dest, rel);
      await mkdir(resolve(target, '..'), { recursive: true, mode: 0o700 });
      await writeFile(target, await readFile(source), { mode: 0o600 });
    }
  }

  /** Verifies a staged pack, keeps it as the next version and installs it as the active Knowledge Pack. */
  private async store(from: string, by: string, note: string) {
    const numbers = await this.versionNumbers();
    const version = (numbers[numbers.length - 1] ?? 0) + 1;
    const publishedAt = new Date(this.now()).toISOString();
    const dir = this.versionDir(version);
    const tmp = join(this.root, `version-${randomUUID()}`);
    try {
      await this.copyPack(from, tmp);
      const manifest = await buildKnowledgePackManifest(tmp, {
        packVersion: `org-${version}`,
        publishedAt,
      }).catch(() => {
        throw new GatewayError('KNOWLEDGE_INVALID');
      });
      if (!manifest.files.length) throw new GatewayError('KNOWLEDGE_INVALID');
      const manifestText = JSON.stringify(manifest, null, 2) + '\n';
      const meta: KnowledgeVersion = { version, publishedAt, by, note, documentCount: manifest.files.length };
      await writeFile(join(tmp, MANIFEST_FILE), manifestText, { mode: 0o600 });
      await writeFile(join(tmp, VERSION_FILE), JSON.stringify(meta, null, 2) + '\n', { mode: 0o600 });
      await rename(tmp, dir);
      await this.install(dir, manifestText, meta);
      return { version, documentCount: meta.documentCount };
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Same swap as Desktop's Knowledge Pack refresh: stage, then rename into `current`, keeping the old one until done. */
  private async install(versionDir: string, manifestText: string, meta: KnowledgeVersion) {
    await mkdir(this.packDir, { recursive: true, mode: 0o700 });
    const stage = join(this.packDir, `stage-${randomUUID()}`);
    const current = join(this.packDir, 'current');
    const backup = join(this.packDir, `prev-${randomUUID()}`);
    try {
      await this.copyPack(versionDir, stage);
      const handle = await open(join(stage, 'pack-meta.json'), 'wx', 0o600);
      try {
        await handle.writeFile(
          JSON.stringify(
            {
              packVersion: `org-${meta.version}`,
              publishedAt: meta.publishedAt,
              installedAt: new Date(this.now()).toISOString(),
              manifestUrl: 'org-server',
              manifestSha256: sha256(manifestText),
              documentCount: meta.documentCount,
            },
            null,
            2,
          ),
          'utf8',
        );
      } finally {
        await handle.close();
      }
      const hadCurrent = await stat(current).then(
        () => true,
        () => false,
      );
      if (hadCurrent) await rename(current, backup);
      try {
        await rename(stage, current);
      } catch (error) {
        if (hadCurrent) await rename(backup, current).catch(() => {});
        throw error;
      }
      if (hadCurrent) await rm(backup, { recursive: true, force: true }).catch(() => {});
    } finally {
      await rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }
}
