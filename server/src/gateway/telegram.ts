// Admin Telegram notifications for the Gateway (e.g. when an employee proposes a Skill for the organization).
// Uses STEP_TELEGRAM_TOKEN_FILE + STEP_TELEGRAM_CHAT_ID (or STEP_WATCH_TELEGRAM_* / ~/.config/step-watchdog/watchdog.env,
// matching deploy/gateway-host/deploy.sh). Never logs the token; failures never block staff actions.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type TelegramConfig = { tokenFile: string; chatId: string };

export type SkillProposalAlert = {
  title: string;
  key: string;
  name: string;
  team: string;
  email: string;
  pendingCount: number;
};

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function readWatchEnv(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    out[key] = stripQuotes(trimmed.slice(eq + 1));
  }
  return out;
}

/** Resolves Telegram bot token file + chat id from Gateway env, or falls back to the host watchdog env file. */
export function readTelegramConfig(
  env: Record<string, string | undefined> = process.env,
  defaultWatchEnv = join(homedir(), '.config', 'step-watchdog', 'watchdog.env'),
): TelegramConfig | undefined {
  const disabled = (env.STEP_TELEGRAM_DISABLED ?? '').trim().toLowerCase();
  if (disabled === '1' || disabled === 'true' || disabled === 'off') return undefined;

  let tokenFile = (env.STEP_TELEGRAM_TOKEN_FILE || env.STEP_WATCH_TELEGRAM_TOKEN_FILE || '').trim();
  let chatId = (env.STEP_TELEGRAM_CHAT_ID || env.STEP_WATCH_TELEGRAM_CHAT_ID || '').trim();
  if (!tokenFile || !chatId) {
    const watchEnv = readWatchEnv((env.STEP_WATCH_ENV || defaultWatchEnv).trim());
    tokenFile ||= watchEnv.STEP_WATCH_TELEGRAM_TOKEN_FILE ?? '';
    chatId ||= watchEnv.STEP_WATCH_TELEGRAM_CHAT_ID ?? '';
  }
  if (!tokenFile || !chatId || !existsSync(tokenFile)) return undefined;
  return { tokenFile, chatId };
}

/** Short Thai summary for Telegram. Sends only metadata (never the full Skill instructions). */
export function formatSkillProposalAlert(event: SkillProposalAlert, appOrigin?: string): string {
  const who = event.name ? `${event.name} (${event.email})` : event.email;
  const team = event.team ? ` · ทีม ${event.team}` : '';
  const where = appOrigin
    ? `${appOrigin.replace(/\/+$/, '')}/settings (ตั้งค่า › คลังความรู้ STeP › Skill องค์กร)`
    : 'ตั้งค่า › คลังความรู้ STeP › Skill องค์กร';
  return [
    'STeP AI · มีผู้เสนอ Skill องค์กรใหม่',
    `ชื่อ: ${event.title}`,
    `ผู้เสนอ: ${who}${team}`,
    `รอตรวจทั้งหมด: ${event.pendingCount} รายการ`,
    `ตรวจได้ที่: ${where}`,
  ].join('\n');
}

export async function sendTelegramMessage(
  config: TelegramConfig,
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const token = readFileSync(config.tokenFile, 'utf8').trim();
  if (!token) return;
  const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: config.chatId, text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Telegram responded ${res.status}`);
}
