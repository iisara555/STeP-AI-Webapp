// Folder layout of ADR 0001 §2. Every path is built from validated ids under the data root, and a Workspace is
// looked up only under its owner's folder, so one user's request can never name another user's Workspace.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  parse,
  UserId,
  WorkspaceError,
  WorkspaceId,
  WorkspaceRecord,
  type ConversationMessage,
  type ConversationSummary,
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
    await rename(temp, file);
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
    .map(({ id, title, status, updatedAt, pinned }) => ({
      id,
      title,
      status,
      ...(typeof updatedAt === 'string' ? { updatedAt } : {}),
      ...(pinned === true ? { pinned } : {}),
    }));
}

/**
 * Each conversation's messages as the web reads them, written by the runtime after every change, so opening an older
 * chat of a stopped Workspace does not start a runtime (which, at capacity, would stop someone else's).
 */
export const CONVERSATION_HISTORY_DIR = 'conversation-history';
const HISTORY_FILE = /^[A-Za-z0-9_-]{1,200}$/;

export function conversationHistoryFile(dir: string, sessionId: string) {
  return HISTORY_FILE.test(sessionId) ? join(dir, CONVERSATION_HISTORY_DIR, `${sessionId}.json`) : null;
}

/** The saved messages, or null when there is no usable copy (then the runtime answers, as before). */
export async function readConversationHistory(
  dataRoot: string,
  userId: string,
  workspaceId: string,
  sessionId: string,
): Promise<ConversationMessage[] | null> {
  const file = conversationHistoryFile(workspacePaths(dataRoot, userId, workspaceId).dir, sessionId);
  if (!file) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const valid = raw.every(
    (m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.text === 'string',
  );
  return valid ? (raw as ConversationMessage[]) : null;
}
