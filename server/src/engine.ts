// Runs the Desktop engine (harness/desktop/electron) without Electron, for one employee at a time.
// ADR 0001: the engine comes from the pinned Harness submodule and is never copied here.
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from '../../harness/desktop/electron/store.ts';
import { WorkService, type Harness } from '../../harness/desktop/electron/service.ts';
import { defaultPolicy, type Policy } from '../../harness/desktop/electron/policy.ts';
import { KnowledgePackManager } from '../../harness/desktop/electron/knowledge-pack.ts';
import { searchPublicWeb } from '../../harness/desktop/electron/public-search.ts';
import type { ProviderAdapter, ProviderContext } from '../../harness/desktop/electron/providers.ts';
import type { Connection, RunEvent } from '../../harness/desktop/src/types.ts';
import { PUBLIC_WEB_INSTRUCTIONS, publicWebHost, type PublicWebOptions } from './public-web.ts';
import { workspaceInstructions, workspaceToolsHost } from './workspace-tools.ts';
import { parseOrgEmailDomains, wrapOrgEmailPrivacy } from './org-email-privacy.ts';
import { inWebFirstRun } from './web-search/evidence.ts';
import type { OrgSkillChanges } from './workspace/contract.ts';

export const HARNESS_ROOT = resolve(import.meta.dirname, '../../harness');

/**
 * The server profile of the Desktop policy. The privacy check is on because staff data passes through a shared
 * machine; authority checks keep the Desktop default. The tool loop is on only with a restricted host: the
 * single-user CLI's public web host, or a Cloud Workspace's read-only host (Skills, STeP documents, own files).
 */
export function serverPolicy(
  options: { publicWeb?: boolean; workspaceTools?: boolean; chatClarification?: boolean } = {},
): Policy {
  const policy = defaultPolicy();
  policy.source = 'managed';
  policy.checks = { ...policy.checks, privacy: true };
  for (const off of [
    'toolLoop',
    'hybridSkillSelection',
    'autoMode',
    'shellByAi',
    'autopilot',
    'sandbox',
    'mcp',
    'copilot',
    'compatibleProviders',
    'headless',
    'staffSkills',
    'vault',
  ] as const)
    policy.features[off] = false;
  policy.features.toolLoop = options.publicWeb === true || options.workspaceTools === true;
  policy.features.hybridSkillSelection = options.workspaceTools === true;
  // As on Desktop: when a first chat message fits several Skills that make different work, the Skill selection may ask
  // once which one is meant, on the same question card as ask_user. It needs the selection and someone to answer.
  policy.features.chatClarification = options.workspaceTools === true && options.chatClarification !== false;
  // The organization's document model gets its full answer allowance; without a limit the engine asks for 8,192 tokens,
  // which cuts long drafts. The AI gateway still caps each answer at the limit in its own settings file.
  policy.modelLimits = { ...policy.modelLimits, 'step-long': { maxOutputTokens: 32_000 } };
  return policy;
}

export type Runtime = (
  connection: Connection,
  webSearch?: boolean,
) => Promise<{ adapter: ProviderAdapter; context: Omit<ProviderContext, 'signal' | 'emit'> }>;

export type EngineOptions = {
  /** This employee's own folder; the engine keeps its SQLite file and work files there and nowhere else. */
  dataDir: string;
  runtime: Runtime;
  emit?: (event: RunEvent) => void;
  policy?: Policy;
  root?: string;
  /** Public web search for public facts; tests pass a synthetic one. */
  publicSearch?: (query: string, signal: AbortSignal) => Promise<string>;
  /** Explicit per-run consent for the public-only CLI trial; absent for Workspace runtimes. */
  publicWeb?: { fetchPage?: PublicWebOptions['fetchPage'] };
  /** A Cloud Workspace's read-only tool loop over its own files folder (workspace-tools.ts). */
  workspaceTools?: {
    filesDir: string;
    allowWeb?: () => boolean;
    browserUrl?: string;
    browserToken?: import('./workspace-tools.ts').WorkspaceToolsOptions['browserToken'];
    fetchPage?: import('./workspace-tools.ts').WorkspaceToolsOptions['fetchPage'];
    renderBrowser?: import('./workspace-tools.ts').WorkspaceToolsOptions['renderBrowser'];
    onPlan?: import('./workspace-tools.ts').WorkspaceToolsOptions['onPlan'];
    onStep?: import('./workspace-tools.ts').WorkspaceToolsOptions['onStep'];
    inPlanWorkflow?: import('./workspace-tools.ts').WorkspaceToolsOptions['inPlanWorkflow'];
    memoryTool?: import('./workspace-tools.ts').WorkspaceToolsOptions['memoryTool'];
    memoryHost?: import('./workspace-tools.ts').WorkspaceToolsOptions['memoryHost'];
    generateImage?: import('./workspace-tools.ts').WorkspaceToolsOptions['generateImage'];
    makeSpeech?: import('./workspace-tools.ts').WorkspaceToolsOptions['makeSpeech'];
    media?: import('./workspace-tools.ts').WorkspaceToolsOptions['media'];
    readPicture?: import('./workspace-tools.ts').WorkspaceToolsOptions['readPicture'];
    browserActions?: import('./workspace-tools.ts').WorkspaceToolsOptions['browserActions'];
    browserHost?: import('./workspace-tools.ts').WorkspaceToolsOptions['browserHost'];
    python?: import('./workspace-tools.ts').WorkspaceToolsOptions['python'];
    pythonHost?: import('./workspace-tools.ts').WorkspaceToolsOptions['pythonHost'];
    browserFiles?: import('./workspace-tools.ts').WorkspaceToolsOptions['browserFiles'];
    /** Web pages the AI makes open in the chat; only changes what the AI is told (artifact_save does the work). */
    webApps?: () => boolean;
    connectors?: import('./workspace-tools.ts').WorkspaceToolsOptions['connectors'];
    mcpHost?: import('./workspace-tools.ts').WorkspaceToolsOptions['mcpHost'];
    scheduleHost?: import('./workspace-tools.ts').WorkspaceToolsOptions['scheduleHost'];
    conversationTexts?: import('./workspace-tools.ts').WorkspaceToolsOptions['conversationTexts'];
    /** What administrators changed in the Skills from the web, as of the latest run. */
    orgSkills?: () => OrgSkillChanges | undefined;
  };
  /** Directory holding administrator-refreshed Knowledge Pack overlays, if configured. */
  knowledgePackDir?: string;
  /** Ask the employee a structured question with options (ask_user card). */
  ask?: Harness['ask'];
};

type SkillEntry = { name: string; path?: string; owner?: string; title?: string; description?: string };

/** The Harness catalog as administrators left it on the web: withdrawn Skills gone, edited ones described anew. */
function withOrgSkills(entries: SkillEntry[], changes?: OrgSkillChanges): SkillEntry[] {
  if (!changes) return entries;
  const withdrawn = new Set(changes.withdrawn);
  const edited = new Map(changes.edited.map((skill) => [skill.key, skill]));
  return entries
    .filter((entry) => !withdrawn.has(entry.name))
    .map((entry) => {
      const skill = edited.get(entry.name);
      return skill
        ? { ...entry, title: skill.title, description: skill.description || entry.description }
        : entry;
    });
}

/**
 * WorkService reads a chosen Skill's SKILL.md from the Harness folder itself and has no hook for another text, so its
 * reader is wrapped here. A Harness that renames it stops the runtime at start (and test:engine), instead of quietly
 * answering from the old text.
 */
function readEditedSkills(work: WorkService, edited: (path: string) => Promise<string | undefined>) {
  const engine = work as unknown as { contextFile?: (path: string) => Promise<string> };
  const read = engine.contextFile;
  if (typeof read !== 'function') throw new Error('ENGINE_SKILL_READER_MISSING');
  engine.contextFile = async (path) => (await edited(path)) ?? read.call(work, path);
}

const load = (root: string, path: string) => import(pathToFileURL(join(root, path)).href);

export async function createEngine({
  dataDir,
  runtime,
  emit = () => {},
  policy = serverPolicy(),
  root = HARNESS_ROOT,
  publicWeb,
  workspaceTools,
  knowledgePackDir,
  ask,
  publicSearch = (query, signal) => searchPublicWeb(query, signal, policy.network?.proxyUrl),
}: EngineOptions) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const [routing, routerPolicy, privacy, documents, outputs, skillCatalog] = await Promise.all([
    load(root, 'src/modules/router/service.js'),
    load(root, 'src/modules/router/index.js'),
    load(root, 'src/modules/privacy/index.js'),
    load(root, 'src/modules/privacy/document.js'),
    load(root, 'src/modules/output-manager.js'),
    load(root, 'src/modules/skills/catalog.js'),
  ]);
  const store = new Store(join(dataDir, 'workspace.sqlite'));
  const knowledgePack = knowledgePackDir
    ? new KnowledgePackManager(knowledgePackDir, root, () => policy)
    : undefined;
  if (!store.settings().workspace) store.put('settings', 'main', { ...store.settings(), workspace: dataDir });
  // As in electron/main.ts, without the Vault masking (vault is off on the server) and without Electron paths.
  const scanText = wrapOrgEmailPrivacy(
    (text: string, options?: any) => privacy.evaluatePrivacyGate(text, options),
    parseOrgEmailDomains(process.env.STEP_ORG_EMAIL_DOMAINS),
  );
  const allSkills = skillCatalog.createSkillCatalog(root) as () => Promise<SkillEntry[]>;
  const editedSkillText = async (path: string) => {
    const edited = workspaceTools?.orgSkills?.()?.edited;
    if (!edited?.length || !path.endsWith('/SKILL.md')) return undefined;
    const name = (await allSkills()).find((entry) => entry.path === path)?.name;
    const skill = edited.find((entry) => entry.key === name);
    // The engine shows a Skill by its first heading.
    return skill && (/^#\s+\S/m.test(skill.instructions) ? '' : `# ${skill.title}\n\n`) + skill.instructions;
  };
  const harness: Harness = {
    permissionMode: () => 'ask',
    memoryDir: () => dataDir,
    root,
    route: (query: string, options: any = {}) =>
      routing.queryStepRouter(query, {
        autoRoute: policy.features.autoRouting,
        authorityChecks: policy.checks.authority,
        ...options,
      }),
    contextPolicy: routerPolicy.classifyContextPolicy,
    modelLimits: (connection) =>
      policy.modelLimits?.[connection.model] || policy.modelLimits?.[connection.provider + ':*'] || {},
    privacy: scanText,
    publicSearch: async (query, signal) => {
      const found = await publicSearch(query, signal);
      // WorkService records returned sources. Reject unreviewed content before it enters its trace.
      if (publicWeb) {
        const review = scanText(found);
        if (review.action !== 'pass' || review.redactedText !== found)
          throw new Error('PRIVACY_REVIEW_REQUIRED');
      }
      return found;
    },
    catalog: workspaceTools
      ? (() => {
          const desktopOnly = new Set(['browser-form-assistant']);
          const hiddenOwners = new Set(['ai-admin', 'developer']);
          return async () =>
            withOrgSkills(await allSkills(), workspaceTools.orgSkills?.()).filter(
              (entry) =>
                !desktopOnly.has(String(entry.name || '')) &&
                !hiddenOwners.has(String(entry.owner || '').toLowerCase()),
            );
        })()
      : allSkills,
    ...(knowledgePack ? { knowledgeRoot: () => knowledgePack.activeRoot() } : {}),
    ...(ask ? { ask } : {}),
    documentMetadata: knowledgePack
      ? (ids) => knowledgePack.overlayDocumentMetadata(ids, routing.loadDocumentContextMetadata)
      : routing.loadDocumentContextMetadata,
    documentCatalog: knowledgePack
      ? async () => (await knowledgePack.overlayDocumentCatalog()) || routing.loadDocumentCatalog()
      : routing.loadDocumentCatalog,
    // A run marked web-first (a current public question with the organization's search) answers without tools.
    toolLoop: () => Boolean((publicWeb || workspaceTools) && policy.features.toolLoop && !inWebFirstRun()),
    ...(publicWeb && policy.features.toolLoop
      ? {
          toolInstructions: () => PUBLIC_WEB_INSTRUCTIONS,
          tools: async (scope) =>
            publicWebHost(scope, { privacy: scanText, proxyUrl: policy.network?.proxyUrl, ...publicWeb }),
        }
      : workspaceTools && policy.features.toolLoop
        ? {
            toolInstructions: () =>
              workspaceInstructions(workspaceTools.filesDir, scanText, {
                webEnabled: workspaceTools.allowWeb ? workspaceTools.allowWeb() : true,
                imagesEnabled: Boolean(workspaceTools.generateImage),
                mediaEnabled: Boolean(workspaceTools.makeSpeech || workspaceTools.media),
                memory: Boolean(workspaceTools.memoryHost && workspaceTools.memoryTool?.()),
                taskBrowser: Boolean(workspaceTools.browserHost && workspaceTools.browserActions?.()),
                python: Boolean(workspaceTools.pythonHost && workspaceTools.python?.()),
                browserFiles: Boolean(workspaceTools.browserFiles?.()),
                webApps: Boolean(workspaceTools.webApps?.()),
                connectors: workspaceTools.mcpHost ? (workspaceTools.connectors?.() ?? []) : [],
                schedules: Boolean(workspaceTools.scheduleHost),
                ...(workspaceTools.conversationTexts
                  ? { conversationTexts: workspaceTools.conversationTexts() }
                  : {}),
              }),
            tools: async (scope) =>
              workspaceToolsHost(scope, harness, {
                privacy: (text) => scanText(text),
                filesDir: workspaceTools.filesDir,
                history: store,
                allowWeb: workspaceTools.allowWeb ?? (() => true),
                proxyUrl: policy.network?.proxyUrl,
                ...(workspaceTools.browserUrl ? { browserUrl: workspaceTools.browserUrl } : {}),
                ...(workspaceTools.browserToken ? { browserToken: workspaceTools.browserToken } : {}),
                ...(workspaceTools.fetchPage ? { fetchPage: workspaceTools.fetchPage } : {}),
                ...(workspaceTools.renderBrowser ? { renderBrowser: workspaceTools.renderBrowser } : {}),
                ...(workspaceTools.onPlan ? { onPlan: workspaceTools.onPlan } : {}),
                ...(workspaceTools.onStep ? { onStep: workspaceTools.onStep } : {}),
                ...(workspaceTools.inPlanWorkflow ? { inPlanWorkflow: workspaceTools.inPlanWorkflow } : {}),
                ...(workspaceTools.generateImage ? { generateImage: workspaceTools.generateImage } : {}),
                ...(workspaceTools.makeSpeech ? { makeSpeech: workspaceTools.makeSpeech } : {}),
                ...(workspaceTools.media ? { media: workspaceTools.media } : {}),
                ...(workspaceTools.memoryTool && workspaceTools.memoryHost
                  ? { memoryTool: workspaceTools.memoryTool, memoryHost: workspaceTools.memoryHost }
                  : {}),
                ...(workspaceTools.browserActions && workspaceTools.browserHost
                  ? {
                      browserActions: workspaceTools.browserActions,
                      browserHost: workspaceTools.browserHost,
                      ...(workspaceTools.browserFiles ? { browserFiles: workspaceTools.browserFiles } : {}),
                    }
                  : {}),
                ...(workspaceTools.python && workspaceTools.pythonHost
                  ? { python: workspaceTools.python, pythonHost: workspaceTools.pythonHost }
                  : {}),
                ...(workspaceTools.connectors && workspaceTools.mcpHost
                  ? { connectors: workspaceTools.connectors, mcpHost: workspaceTools.mcpHost }
                  : {}),
                skillText: editedSkillText,
                ...(workspaceTools.scheduleHost ? { scheduleHost: workspaceTools.scheduleHost } : {}),
                ...(workspaceTools.readPicture && policy.features.vision
                  ? { readPicture: workspaceTools.readPicture }
                  : {}),
              }),
          }
        : {}),
    hybridSkillSelection: () => policy.features.hybridSkillSelection,
    chatClarification: () => policy.features.chatClarification,
    visionEnabled: () => policy.features.vision,
    answerCheck: () => policy.features.answerCheck,
    autoEffort: () => policy.features.autoEffort,
    skillMetadata: async (id) => {
      const m = await routing.loadSkillContextMetadata(id);
      return { ...m, mandatoryReferences: await routing.loadDocumentContextMetadata(m?.mandatory || []) };
    },
    documentPrivacy: (path: string, options: any = {}) =>
      documents.evaluateDocumentPrivacy(path, { ...options, scan: policy.checks.privacy }),
    nextOutput: outputs.getNextOutputPath,
  };
  const work = new WorkService(store, harness, runtime, emit);
  if (workspaceTools?.orgSkills) readEditedSkills(work, editedSkillText);
  return { store, work, harness, policy, close: () => store.close() };
}

export type Engine = Awaited<ReturnType<typeof createEngine>>;
