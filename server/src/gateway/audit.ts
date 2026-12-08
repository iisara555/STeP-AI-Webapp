// Audit metadata (ADR 0001 §3): who did what, when, and how it ended. Prompts, answers, file and Workspace names
// never go here; the entry shape has no field that could carry them.
import { appendFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export type AuditEntry = {
  actor: string;
  action: string;
  workspaceId?: string;
  runId?: string;
  outcome: string;
  code?: string;
};

export type StoredAuditEntry = AuditEntry & { at: string };

export type Audit = (entry: AuditEntry) => void;

/** One JSON line per entry in <dataRoot>/audit/<UTC day>.jsonl, readable by the service user only. */
export function fileAudit(dataRoot: string, now: () => number = Date.now): Audit {
  const dir = join(dataRoot, 'audit');
  let writing: Promise<void> = mkdir(dir, { recursive: true, mode: 0o700 }).then(() => {});
  return (entry) => {
    const at = new Date(now()).toISOString();
    const line = JSON.stringify({
      at,
      actor: entry.actor,
      action: entry.action,
      ...(entry.workspaceId ? { workspaceId: entry.workspaceId } : {}),
      ...(entry.runId ? { runId: entry.runId } : {}),
      outcome: entry.outcome,
      ...(entry.code ? { code: entry.code } : {}),
    });
    writing = writing
      .then(() => appendFile(join(dir, `${at.slice(0, 10)}.jsonl`), line + '\n', { mode: 0o600 }))
      .catch(() => {});
  };
}

export type AuditQuery = {
  day?: string;
  days?: number;
  actor?: string;
  action?: string;
  outcome?: string;
  onlyFailures?: boolean;
  limit?: number;
};

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const FAILURE_OUTCOMES = new Set(['failed', 'error', 'denied', 'refused', 'rejected']);

export async function readAuditEntries(
  dataRoot: string,
  query: AuditQuery = {},
): Promise<{ entries: StoredAuditEntry[]; daysAvailable: string[]; truncated: boolean }> {
  const dir = join(dataRoot, 'audit');
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { entries: [], daysAvailable: [], truncated: false };
  }
  const daysAvailable = names
    .map((n) => DAY_FILE.exec(n)?.[1])
    .filter((d): d is string => Boolean(d))
    .sort()
    .reverse();

  const daysWanted = query.day
    ? daysAvailable.includes(query.day)
      ? [query.day]
      : []
    : daysAvailable.slice(0, Math.min(Math.max(Number(query.days ?? 7), 1), 31));

  const limit = Math.min(Math.max(Number(query.limit ?? 200), 1), 500);
  const actorNeedle = query.actor?.trim().toLowerCase() || '';
  const actionNeedle = query.action?.trim().toLowerCase() || '';
  const outcomeNeedle = query.outcome?.trim().toLowerCase() || '';

  const matched: StoredAuditEntry[] = [];
  let truncated = false;
  for (const day of daysWanted) {
    const raw = await readFile(join(dir, `${day}.jsonl`), 'utf8').catch(() => '');
    if (!raw) continue;
    const lines = raw.trimEnd().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]?.trim();
      if (!line) continue;
      let parsed: any;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (
        !parsed ||
        typeof parsed.at !== 'string' ||
        typeof parsed.actor !== 'string' ||
        typeof parsed.action !== 'string'
      )
        continue;
      const entry: StoredAuditEntry = {
        at: parsed.at,
        actor: parsed.actor,
        action: parsed.action,
        ...(typeof parsed.workspaceId === 'string' ? { workspaceId: parsed.workspaceId } : {}),
        ...(typeof parsed.runId === 'string' ? { runId: parsed.runId } : {}),
        outcome: typeof parsed.outcome === 'string' ? parsed.outcome : '',
        ...(typeof parsed.code === 'string' ? { code: parsed.code } : {}),
      };
      if (actorNeedle && !entry.actor.toLowerCase().includes(actorNeedle)) continue;
      if (actionNeedle && !entry.action.toLowerCase().includes(actionNeedle)) continue;
      if (outcomeNeedle && entry.outcome.toLowerCase() !== outcomeNeedle) continue;
      if (query.onlyFailures && !FAILURE_OUTCOMES.has(entry.outcome.toLowerCase()) && !entry.code) continue;
      matched.push(entry);
      if (matched.length >= limit) {
        truncated = i > 0 || day !== daysWanted.at(-1);
        return { entries: matched, daysAvailable, truncated };
      }
    }
  }
  return { entries: matched, daysAvailable, truncated };
}

function csvCell(value: unknown): string {
  const raw = value === undefined || value === null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function auditEntriesToCsv(entries: StoredAuditEntry[]): string {
  const header = ['at', 'actor', 'action', 'outcome', 'code', 'workspaceId', 'runId'].join(',');
  const rows = entries.map((e) =>
    [e.at, e.actor, e.action, e.outcome, e.code ?? '', e.workspaceId ?? '', e.runId ?? '']
      .map(csvCell)
      .join(','),
  );
  return '\uFEFF' + [header, ...rows].join('\r\n') + '\r\n';
}
