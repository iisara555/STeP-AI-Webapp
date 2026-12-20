// STeP Organization Knowledge Base for Cloud Workspace: reads the pinned Harness knowledge registry and any
// SHA-256-verified Knowledge Pack overlay installed by administrators, keeping restricted documents unreadable.
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  OrganizationKnowledge,
  type CatalogEntry,
  type RegistryEntry,
} from '../../../harness/desktop/electron/knowledge.ts';
import {
  KnowledgePackManager,
  type KnowledgePackStatus,
} from '../../../harness/desktop/electron/knowledge-pack.ts';
import { defaultPolicy, type Policy } from '../../../harness/desktop/electron/policy.ts';
const HARNESS_ROOT = resolve(import.meta.dirname, '../../../harness');
import { GatewayError } from './runs.ts';
import { KnowledgeEditor } from './knowledge-editor.ts';

export type KnowledgeDocumentDetail = RegistryEntry & { content: string };

export type KnowledgeOverview = {
  status: KnowledgePackStatus & { documentCount: number; managedHere?: boolean };
  documents: RegistryEntry[];
};

const SAFE_ID = /^[a-z0-9_-]{1,80}$/i;

export class KnowledgeService {
  readonly pack: KnowledgePackManager;
  /** Administrators' web edits, kept as versions on this server (see knowledge-editor.ts). */
  readonly editor: KnowledgeEditor;
  private readonly bundledRoot: string;
  private readonly org: OrganizationKnowledge;
  private bundledCatalog?: () => Promise<CatalogEntry[]>;
  private inFlight?: Promise<KnowledgeOverview>;
  private privacy?: Promise<(text: string) => unknown>;

  constructor(options: {
    dataRoot: string;
    bundledRoot?: string;
    policy?: () => Policy;
    allowLocalHttp?: boolean;
    fetcher?: typeof fetch;
    now?: () => number;
  }) {
    this.bundledRoot = resolve(options.bundledRoot ?? HARNESS_ROOT);
    const getPolicy = options.policy ?? (() => defaultPolicy());
    this.pack = new KnowledgePackManager(
      join(resolve(options.dataRoot), 'knowledge-pack'),
      this.bundledRoot,
      getPolicy,
      {
        ...(options.allowLocalHttp ? { allowLocalHttp: true } : {}),
        ...(options.fetcher ? { fetcher: options.fetcher } : {}),
      },
    );
    this.editor = new KnowledgeEditor({
      dataRoot: options.dataRoot,
      activeRoot: () => this.pack.activeRoot(),
      ...(options.now ? { now: options.now } : {}),
    });
    this.org = new OrganizationKnowledge(
      () => this.pack.activeRoot(),
      () => this.catalog(),
      this.bundledRoot,
    );
  }

  private async catalog(): Promise<CatalogEntry[]> {
    const overlay = await this.pack.overlayDocumentCatalog();
    if (overlay) return overlay;
    if (!this.bundledCatalog) {
      const modUrl = pathToFileURL(join(this.bundledRoot, 'src/modules/router/service.js')).href;
      this.bundledCatalog = async () => {
        const mod = await import(modUrl);
        return mod.loadDocumentCatalog();
      };
    }
    return this.bundledCatalog();
  }

  /** Run at Gateway start: documents the pinned Harness updated replace older managed copies (see knowledge-editor.ts). */
  followHarness() {
    return this.editor.followHarness(this.bundledRoot);
  }

  async status(): Promise<KnowledgePackStatus & { documentCount: number }> {
    const raw = this.pack.status();
    if (typeof raw.documentCount === 'number' && raw.documentCount > 0) {
      return raw as KnowledgePackStatus & { documentCount: number };
    }
    const docs = await this.org.registry();
    return { ...raw, documentCount: docs.length };
  }

  async list(): Promise<KnowledgeOverview> {
    const [documents, status, managed] = await Promise.all([
      this.org.registry(),
      this.status(),
      this.editor.managed(),
    ]);
    return { status: { ...status, ...(managed ? { managedHere: true } : {}) }, documents };
  }

  async read(rawId: string): Promise<KnowledgeDocumentDetail> {
    const id = String(rawId || '').trim();
    if (!SAFE_ID.test(id)) throw new GatewayError('KNOWLEDGE_NOT_FOUND');
    const registry = await this.org.registry();
    const meta = registry.find((doc) => doc.id === id);
    if (!meta || !meta.path) throw new GatewayError('KNOWLEDGE_NOT_FOUND');

    const active = this.pack.activeRoot();
    const candidates = meta.path.startsWith('docs/knowledge/')
      ? active === this.bundledRoot
        ? [active]
        : [active, this.bundledRoot]
      : [this.bundledRoot];

    for (const base of candidates) {
      const full = resolve(base, meta.path);
      const rel = relative(base, full);
      if (rel.startsWith('..') || isAbsolute(rel)) continue;
      const info = await lstat(full).catch(() => undefined);
      if (!info || info.isSymbolicLink() || !info.isFile()) continue;
      const [realBase, realFile] = await Promise.all([
        realpath(base).catch(() => ''),
        realpath(full).catch(() => ''),
      ]);
      if (!realBase || !realFile) continue;
      const realRel = relative(realBase, realFile);
      if (realRel.startsWith('..') || isAbsolute(realRel)) continue;
      const content = await readFile(realFile, 'utf8').catch(() => '');
      if (content) return { ...meta, content };
    }
    throw new GatewayError('KNOWLEDGE_NOT_FOUND');
  }

  async refresh(options?: { manifestUrl?: string; fetcher?: typeof fetch }): Promise<KnowledgeOverview> {
    // Once administrators edit knowledge here, the GitHub pack would replace their versions: history restores instead.
    if (await this.editor.managed()) throw new GatewayError('KNOWLEDGE_MANAGED_HERE');
    if (this.inFlight) return this.inFlight;
    const job = (async () => {
      const nextStatus = await this.pack.refresh(options);
      const documents = await this.org.registry();
      return {
        status: {
          ...nextStatus,
          documentCount: nextStatus.documentCount ?? documents.length,
        },
        documents,
      };
    })();
    this.inFlight = job;
    try {
      return await job;
    } finally {
      if (this.inFlight === job) this.inFlight = undefined;
    }
  }

  /**
   * Desktop's privacy gate over a document an administrator is about to publish. Knowledge goes to the AI with every
   * question that matches it, so anything the gate flags is shown to the administrator, who must confirm it is fine.
   */
  async privacyFindings(text: string): Promise<string[]> {
    this.privacy ??= import(pathToFileURL(join(this.bundledRoot, 'src/modules/privacy/index.js')).href).then(
      (mod) => mod.evaluatePrivacyGate,
    );
    const review = (await this.privacy)(text) as { action: string; findings?: { type: string }[] };
    if (review.action === 'pass') return [];
    const types = [...new Set((review.findings ?? []).map((f) => f.type))];
    return types.length ? types : ['unknown'];
  }

  async reset(): Promise<KnowledgeOverview> {
    if (await this.editor.managed()) throw new GatewayError('KNOWLEDGE_MANAGED_HERE');
    if (this.inFlight) throw new GatewayError('COMPONENT_BUSY');
    const nextStatus = await this.pack.reset();
    const documents = await this.org.registry();
    return {
      status: {
        ...nextStatus,
        documentCount: nextStatus.documentCount ?? documents.length,
      },
      documents,
    };
  }
}
