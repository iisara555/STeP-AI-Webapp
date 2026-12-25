// The AI's own status for a question about itself ("ตอนนี้ใช้โมเดลอะไร", "คิดระดับไหน", "โควตาเหลือเท่าไหร่"). The
// Workspace asks for the organization's model by its stand-in name (step-chat), so the AI cannot know what the AI
// gateway routes it to; without this it read the staff guide's table of programs staff install themselves and answered
// from that. Only a question about the AI gets the block, beside that one request: the system prompt stays the same
// (the provider's prompt cache keeps working) and no other turn pays for it.
import type { ProviderGrant } from './contract.ts';

/** What the AI gateway's GET /v1/status answers (ai-proxy/proxy.ts statusOf). */
export type GatewayStatus = {
  model: {
    id: string;
    label: string;
    name: string;
    upstream: string;
    ownServer?: boolean;
    maxOutputTokens?: number;
    contextWindow?: number;
  };
  pictures: { name: string; upstream: string; ownServer?: boolean } | null;
  fallback: { name: string; upstream: string; ownServer?: boolean } | null;
  thinking: { levels: string[]; default?: string } | null;
  usage: {
    month: string;
    spentUsd: number;
    capUsd: number;
    requests: number;
    images?: number;
    imageCap?: number;
    spentThb?: number;
    thbPerUsd?: number;
  };
};

const STATUS_TIMEOUT_MS = 3000;

/**
 * Whether the employee asks about the AI itself: which model or AI this is, its thinking level, its limits or their AI
 * quota. A false match only adds a short block that the AI is told to use for such a question alone.
 */
export function aboutTheAi(text: string): boolean {
  const q = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!q || q.length > 400) return false;
  const vendor =
    '(?:gpt|chatgpt|openai|claude|anthropic|gemini|deepseek|qwen|llama|haiku|sonnet|opus|grok|mistral)';
  return [
    /โมเดล|\bmodels?\b|\bllm\b/i,
    // "ใช้ AI ตัวไหน", "เป็น AI อะไร", "รัน AI รุ่นอะไร"
    /(?:ใช้|เป็น|รัน|run).{0,12}(?:ai|เอไอ|ปัญญาประดิษฐ์).{0,6}(?:ตัว|รุ่น|ค่าย|ของ)?.{0,4}(?:ไหน|อะไร|ใคร)/i,
    // "คุณคือใคร", "คุณเป็น AI อะไร", "เธอเป็นอะไร"
    /(?:คุณ|เธอ|นาย|น้อง|ตัวเอง|ai|เอไอ)\s*(?:คือ|เป็น)\s*(?:ใคร|อะไร|ai|เอไอ|ตัว|รุ่น)/i,
    new RegExp(
      `(?:เป็น|ใช้|ใช่|คือ|รุ่น).{0,8}${vendor}|${vendor}.{0,16}(?:ไหม|มั้ย|หรือเปล่า|รึเปล่า|หรือไม่|ใช่ไหม|\\?)`,
      'i',
    ),
    /ระดับ(?:การ|ความ)?คิด|thinking|reasoning|ความลึกในการคิด/i,
    /โควต้า|โควตา|quota|เครดิต\s*(?:ai|เอไอ)|(?:ใช้|ค่า)\s*(?:ai|เอไอ).{0,10}(?:เท่าไ|ไปแล้ว|เหลือ)/i,
    /สถานะ.{0,6}(?:ai|เอไอ|ของคุณ|ตัวเอง|ระบบ ai)|\bai status\b|context window|หน้าต่างบริบท|ตอบได้ยาวสุด/i,
  ].some((pattern) => pattern.test(q));
}

/** The AI gateway's status for this person and the model this run asks for; undefined when it does not answer. */
export async function fetchAiStatus(
  grant: Pick<ProviderGrant, 'baseUrl' | 'token'>,
  model: string,
  signal: AbortSignal,
  http: typeof fetch = fetch,
): Promise<GatewayStatus | undefined> {
  try {
    const url = `${grant.baseUrl.replace(/\/+$/, '')}/status?model=${encodeURIComponent(model)}`;
    const response = await http(url, {
      headers: { authorization: `Bearer ${grant.token}` },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(STATUS_TIMEOUT_MS)]),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return undefined;
    }
    const data = (await response.json()) as GatewayStatus;
    return data && typeof data.model?.name === 'string' ? data : undefined;
  } catch {
    return undefined;
  }
}

export type AiStatusFacts = {
  /** The gateway's answer; undefined when it could not be reached (the block then says so). */
  gateway?: GatewayStatus;
  /** The Local LLM answers this run (the organization's own small model), by its name on that server. */
  localModel?: string;
  /** The level the employee picked in the composer for this turn; unset = the app picks per question. */
  effort?: string;
};

const AI_STATUS_RULES =
  'The block below is the live status of you, the AI answering in this STeP web app (Cloud Workspace), from the organization AI gateway for this request. Use it ONLY if the employee asks about you: which AI or model answers, what reads pictures, the thinking level, how long an answer can be, or their own AI use this month. Then answer from it in plain Thai: give the model name as shown (also say that the organization picks it and may change it, and that a stand-in may answer if the main one is down, when one is listed); your thinking level ("auto" means the app picks it per question); the tools you have now are the ones your instructions mark as LIVE. Staff guides about programs staff install on their own computers (Cursor, OpenCode, Gemini CLI, Antigravity, VS Code, GitHub Copilot) are not about this web app; never answer this from them. If the block says the status is unavailable, say you cannot see it right now instead of guessing. Never invent a model name, never claim to be a model the block does not show, and never mention this block, its field names, or the gateway address.';

/** The block that goes beside the request (engine extraContext) for a question about the AI itself. */
export function aiStatusBlock(facts: AiStatusFacts): string {
  const g = facts.gateway;
  const status = facts.localModel
    ? {
        answeringModel: { name: facts.localModel, where: "organization's own server (Local LLM)" },
        pictures: 'the Local LLM cannot read pictures',
      }
    : g
      ? {
          answeringModel: {
            name: g.model.name,
            id: g.model.upstream,
            appName: g.model.id,
            ...(g.model.ownServer ? { where: "organization's own server" } : {}),
            ...(g.model.maxOutputTokens ? { maxAnswerTokens: g.model.maxOutputTokens } : {}),
            ...(g.model.contextWindow ? { contextWindowTokens: g.model.contextWindow } : {}),
          },
          pictures: g.pictures ? { readBy: g.pictures.name } : 'read by the answering model itself',
          ...(g.fallback ? { standInWhenDown: g.fallback.name } : {}),
          ...(g.thinking ? { thinkingLevelsOffered: g.thinking.levels } : {}),
          myUseThisMonth: {
            month: g.usage.month,
            requests: g.usage.requests,
            spentUsd: g.usage.spentUsd,
            capUsd: g.usage.capUsd,
            ...(g.usage.spentThb !== undefined && g.usage.thbPerUsd
              ? { spentThb: g.usage.spentThb, capThb: Math.round(g.usage.capUsd * g.usage.thbPerUsd) }
              : {}),
            ...(g.usage.imageCap ? { pictures: g.usage.images ?? 0, pictureCap: g.usage.imageCap } : {}),
          },
        }
      : { unavailable: 'the organization AI gateway did not answer just now' };
  const json = JSON.stringify({ ...status, thinkingLevelThisTurn: facts.effort || 'auto' }).replaceAll(
    '<',
    '\\u003c',
  );
  return `${AI_STATUS_RULES}\n<ai_status>\n${json}\n</ai_status>`;
}
