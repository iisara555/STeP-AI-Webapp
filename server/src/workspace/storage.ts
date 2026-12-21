// Folder layout of ADR 0001 §2. Every path is built from validated ids under the data root, and a Workspace is
// looked up only under its owner's folder, so one user's request can never name another user's Workspace.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  parse,
  UserId,
  WorkspaceError,
  WorkspaceId,
  WorkspaceRecord,
  type ConversationMessage,
  type ConversationSummary,
  type DraftState,
  type PlanView,
  type RuntimeSpec,
} from './contract.ts';

const PRIVATE = 0o700;

export function workspacePaths(dataRoot: string, userId: string, workspaceId: string): RuntimeSpec {
  const ownerId = parse(UserId, userId, 'INVALID_ID');
  const id = parse(WorkspaceId, workspaceId, 'INVALID_ID');
  const dir = join(resolve(dataRoot), 'users', ownerId, 'workspaces', id);
  return { workspaceId: id, ownerId, dir, filesDir: join(dir, 'files') };
}

export async function createWorkspaceFolders(dataRoot: string, record: WorkspaceRecord) {
  const paths = workspacePaths(dataRoot, record.ownerId, record.id);
  // mkdir's mode applies only to folders it creates; users/<id> and workspaces/ are private too.
  for (const dir of [
    join(resolve(dataRoot), 'users', record.ownerId),
    join(resolve(dataRoot), 'users', record.ownerId, 'workspaces'),
    paths.dir,
    paths.filesDir,
    join(paths.dir, 'snapshots'),
  ])
    await mkdir(dir, { recursive: true, mode: PRIVATE });
  await saveRecord(dataRoot, record);
  return paths;
}

export async function saveRecord(dataRoot: string, record: WorkspaceRecord) {
  const { dir } = workspacePaths(dataRoot, record.ownerId, record.id);
  const file = join(dir, 'workspace.json');
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(record, null, 2), { mode: 0o600 });
    // Concurrent history reads can briefly lock the destination on Windows.
    // Retry just the atomic rename, never the request or a non-atomic overwrite.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, file);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EBUSY') || attempt >= 5)
          throw error;
        await delay(5 * 2 ** attempt);
      }
    }
  } finally {
    await rm(temp, { force: true });
  }
}

/** The owner's own Workspace, or WORKSPACE_NOT_FOUND; a foreign id looks exactly like one that does not exist. */
export async function readRecord(dataRoot: string, userId: string, workspaceId: string) {
  const { dir, ownerId, workspaceId: id } = workspacePaths(dataRoot, userId, workspaceId);
  let raw: string;
  try {
    raw = await readFile(join(dir, 'workspace.json'), 'utf8');
  } catch {
    throw new WorkspaceError('WORKSPACE_NOT_FOUND');
  }
  const record = WorkspaceRecord.safeParse(JSON.parse(raw));
  if (!record.success || record.data.ownerId !== ownerId || record.data.id !== id)
    throw new WorkspaceError('WORKSPACE_NOT_FOUND');
  return record.data;
}

export async function listRecords(dataRoot: string, userId: string) {
  const ownerId = parse(UserId, userId, 'INVALID_ID');
  let names: string[];
  try {
    names = await readdir(join(resolve(dataRoot), 'users', ownerId, 'workspaces'));
  } catch {
    return [];
  }
  const records: WorkspaceRecord[] = [];
  for (const name of names) {
    if (!WorkspaceId.safeParse(name).success) continue;
    try {
      records.push(await readRecord(dataRoot, ownerId, name));
    } catch {
      // A half-created folder is not a Workspace.
    }
  }
  return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The runtime's own list of its conversations, written in its folder so a stopped Workspace can be listed. */
export const CONVERSATION_INDEX = 'conversations.json';

export async function readConversationIndex(dataRoot: string, userId: string, workspaceId: string) {
  const { dir } = workspacePaths(dataRoot, userId, workspaceId);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(dir, CONVERSATION_INDEX), 'utf8'));
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (c): c is ConversationSummary =>
        typeof c?.id === 'string' && typeof c.title === 'string' && typeof c.status === 'string',
    )
    .map(({ id, title, status, updatedAt, pinned, claimPacketId, hasDraft }) => ({
      id,
      title,
      status,
      ...(typeof updatedAt === 'string' ? { updatedAt } : {}),
      ...(pinned === true ? { pinned } : {}),
      // A stopped Workspace lists the same as a running one: claim chats stay out of the task list, drafts keep
      // their icon.
      ...(typeof claimPacketId === 'string' && claimPacketId ? { claimPacketId } : {}),
      ...(hasDraft === true ? { hasDraft } : {}),
    }));
}

/**
 * Each conversation's messages, draft and plan as the web reads them, written by the runtime after every change, so
 * opening an older chat of a stopped Workspace does not start a runtime (which, at capacity, would stop someone else's).
 */
export const CONVERSATION_HISTORY_DIR = 'conversation-history';
const HISTORY_FILE = /^[A-Za-z0-9_-]{1,200}$/;

export function conversationHistoryFile(dir: string, sessionId: string) {
  return HISTORY_FILE.test(sessionId) ? join(dir, CONVERSATION_HISTORY_DIR, `${sessionId}.json`) : null;
}

/**
 * What opening a chat reads (web/src/gateway.ts session.read + session.plan), as the runtime last saved it. A part
 * that is missing or does not have the expected shape is left out, and the runtime answers that part as before.
 */
export type SavedConversation = {
  messages?: ConversationMessage[];
  draft?: DraftState;
  plan?: PlanView | null;
};

const savedMessages = (raw: unknown) =>
  Array.isArray(raw) &&
  raw.every((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.text === 'string')
    ? (raw as ConversationMessage[])
    : undefined;
const savedDraft = (raw: any) =>
  raw &&
  typeof raw === 'object' &&
  typeof raw.text === 'string' &&
  Number.isInteger(raw.revision) &&
  (raw.versions === undefined || Array.isArray(raw.versions)) &&
  (raw.document === undefined || (raw.document && typeof raw.document === 'object')) &&
  (raw.documentTool === undefined || typeof raw.documentTool === 'string') &&
  (raw.documentVariant === undefined || typeof raw.documentVariant === 'string')
    ? (raw as DraftState)
    : undefined;
const savedPlan = (raw: any) =>
  raw === null
    ? null
    : raw && typeof raw === 'object' && typeof raw.goal === 'string' && Array.isArray(raw.tasks)
      ? (raw as PlanView)
      : undefined;

/** The saved copy of one conversation, or null when there is none to read (then the runtime answers, as before). */
export async function readSavedConversation(
  dataRoot: string,
  userId: string,
  workspaceId: string,
  sessionId: string,
): Promise<SavedConversation | null> {
  const file = conversationHistoryFile(workspacePaths(dataRoot, userId, workspaceId).dir, sessionId);
  if (!file) return null;
  let raw: any;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const saved: SavedConversation = {};
  const messages = savedMessages(raw.messages);
  if (messages) saved.messages = messages;
  const draft = savedDraft(raw.draft);
  if (draft) saved.draft = draft;
  const plan = savedPlan(raw.plan);
  if (plan !== undefined) saved.plan = plan;
  return saved;
}
