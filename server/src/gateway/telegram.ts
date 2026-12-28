// Proposal notifications have a dedicated destination. Watchdog recipients may not be Skill administrators.
import { existsSync, readFileSync } from 'node:fs';
export type TelegramConfig = { tokenFile: string; chatId: string };
export type SkillProposalAlert = { pendingCount: number };
export function readTelegramConfig(
  env: Record<string, string | undefined> = process.env,
): TelegramConfig | undefined {
  if (/^(1|true|off)$/i.test(env.STEP_TELEGRAM_DISABLED?.trim() ?? '')) return undefined;
  const tokenFile = env.STEP_SKILL_TELEGRAM_TOKEN_FILE?.trim();
  const chatId = env.STEP_SKILL_TELEGRAM_CHAT_ID?.trim();
  if (tokenFile && chatId && existsSync(tokenFile)) return { tokenFile, chatId };
  return undefined;
}
export function formatSkillProposalAlert(event: SkillProposalAlert, appOrigin?: string): string {
  const where = appOrigin
    ? new URL('/settings', appOrigin).href
    : 'ตั้งค่า › คลังความรู้ STeP › Skill องค์กร';
  return [
    'STeP AI · ข้อเสนอ Skill องค์กร',
    'รอตรวจทั้งหมด: ' + event.pendingCount + ' รายการ',
    'ตรวจได้ที่: ' + where,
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
