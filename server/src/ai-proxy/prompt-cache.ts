// Prompt caching as the organization AI gateway's standard, for every OpenRouter model (settings file or catalog).
// A cache read costs a fraction of normal input (DeepSeek 0.1×, Claude 0.1×, Gemini 0.25×), so the gateway:
//  - sends a session_id per conversation, so OpenRouter keeps a chat on the provider that already holds its cache
//    from the first answer on (without one it sticks only after a hit, and step-chat has four DeepSeek providers);
//  - asks a model that caches only when told (Claude, Qwen on Alibaba, any model whose cache write costs more than
//    input) to cache with a top-level cache_control, only when the request continues a conversation or tool loop. A
//    cache write there costs about 1.25× input, so a one-off request (one picture to read) is left uncached.
// Models that cache by themselves (DeepSeek, Gemini 2.5+, OpenAI, Grok, Kimi) need no field. Ids sent are one-way hashes.
import { createHash } from 'node:crypto';
import type { AiModel } from './config.ts';

type Message = { role?: unknown; content?: unknown };

/**
 * Whether the model caches only when asked (cache_control); OpenRouter turns the top-level field into the provider's
 * breakpoint. Gemini caches implicitly, and its explicit cache bills storage, so it is never asked.
 */
export function asksForCache(model: Pick<AiModel, 'upstream' | 'price'>) {
  const upstream = model.upstream.toLowerCase();
  if (/^~?google\//.test(upstream)) return false;
  if (/^~?anthropic\/|^~?qwen\/|^~?alibaba\//.test(upstream)) return true;
  const { input, cacheWrite } = model.price;
  return cacheWrite !== undefined && cacheWrite > input;
}

const messagesOf = (input: Record<string, unknown>): Message[] =>
  Array.isArray(input.messages)
    ? (input.messages as Message[]).filter((m) => m && typeof m === 'object')
    : [];

/**
 * A stable id for one conversation of one person on one model: the first system message and the first other message
 * stay the same while a chat or tool loop grows, as OpenRouter's own conversation key assumes.
 */
export function sessionKey(
  input: Record<string, unknown>,
  upstream: string,
  userId: string,
): string | undefined {
  const messages = messagesOf(input);
  const system = messages.find((m) => m.role === 'system' || m.role === 'developer');
  const first = messages.find((m) => m.role !== 'system' && m.role !== 'developer');
  if (!first) return undefined;
  return createHash('sha256')
    .update(
      JSON.stringify(['step-session', userId, upstream, system?.content ?? null, first.content ?? null]),
    )
    .digest('hex')
    .slice(0, 32);
}

/** The request carries an earlier answer or tool result, so its start was sent before and will be sent again. */
const continues = (messages: Message[]) => messages.some((m) => m.role === 'assistant' || m.role === 'tool');

/** Put the gateway's cache fields on an OpenRouter request body (the input is the client's, already checked). */
export function applyPromptCache(
  body: Record<string, unknown>,
  input: Record<string, unknown>,
  model: Pick<AiModel, 'upstream' | 'price' | 'promptCache'>,
  userId: string,
) {
  const mode = model.promptCache ?? 'auto';
  if (mode === 'off') return;
  const session = sessionKey(input, model.upstream, userId);
  if (session) body.session_id = session;
  if (!asksForCache(model)) return;
  const messages = messagesOf(input);
  // A client that marked its own breakpoints keeps them; Claude allows only four.
  if (JSON.stringify(messages).includes('"cache_control"')) return;
  if (mode === 'always' || continues(messages)) body.cache_control = { type: 'ephemeral' };
}
