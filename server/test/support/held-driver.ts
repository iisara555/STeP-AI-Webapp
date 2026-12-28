// Test support: a Workspace runtime that answers only when a test says so, standing for a long job. Conversations
// live in memory; nothing reaches an AI provider.
import assert from 'node:assert/strict';
import type {
  AskResult,
  ConversationMessage,
  HostHandler,
  RuntimeDriver,
  RuntimeEvent,
} from '../../src/workspace/contract.ts';

/**
 * A runtime that answers only when the test says so, to stand for a long job. Every conversation lives in memory
 * per Workspace; nothing reaches an AI provider.
 */
export function heldDriver() {
  const conversations = new Map<string, ConversationMessage[]>();
  const drafts = new Map<string, { text: string; revision: number; invitation?: unknown }>();
  const titles = new Map<string, string>();
  const pending = new Map<string, (result: AskResult) => void>();
  /** Answers given before the runtime received the question; delivered as soon as it does. */
  const early = new Map<string, AskResult>();
  const deliver = (result: AskResult) => {
    if (result.answer) conversations.get(result.sessionId)!.push({ role: 'assistant', text: result.answer });
  };
  const settle = (sessionId: string, result: AskResult) => {
    const done = pending.get(sessionId);
    if (!done) return void early.set(sessionId, result);
    pending.delete(sessionId);
    deliver(result);
    done(result);
  };
  const listeners = new Set<(event: RuntimeEvent) => void>();
  const cancels: string[] = [];
  /** Every draft the runtime was asked to lay into its agency form. */
  const exports: Record<string, unknown>[] = [];
  /** Every question the runtime received, as the Manager sent it. */
  const asks: Record<string, unknown>[] = [];
  /** The Manager's answerer of the latest runtime, for a test to make the runtime's own requests (HostCalls). */
  let host: HostHandler | undefined;
  let next = 0;
  const driver: RuntimeDriver = {
    async start() {
      let exit: (code: number | null) => void = () => {};
      return {
        health: async () => ({ ok: true, workspaceId: '' }),
        onExit: (listener) => void (exit = listener),
        onEvent: (listener) => void listeners.add(listener),
        serve: (handler) => void (host = handler),
        stop: async () => exit(0),
        call: (async (method: string, params: any) => {
          if (method === 'connect') return { ok: true };
          if (method === 'newConversation') {
            const sessionId = `c${++next}`;
            conversations.set(sessionId, []);
            return { sessionId };
          }
          if (method === 'ask') {
            asks.push({ ...params });
            if (params.documentInvitation)
              drafts.set(params.sessionId, { text: '', revision: 0, invitation: params.documentInvitation });
            conversations.get(params.sessionId)!.push({ role: 'user', text: params.text });
            const ready = early.get(params.sessionId);
            early.delete(params.sessionId);
            if (ready) deliver(ready);
            return ready ?? new Promise((done) => pending.set(params.sessionId, done));
          }
          if (method === 'cancel') {
            cancels.push(params.sessionId);
            assert.ok(pending.has(params.sessionId), 'a cancel arrives after the question it cancels');
            settle(params.sessionId, {
              sessionId: params.sessionId,
              status: 'cancelled',
              code: 'CANCELLED',
              sources: [],
            });
            return { ok: true };
          }
          if (method === 'messages')
            return (conversations.get(params.sessionId) ?? []).map((m, index) => ({ ...m, index }));
          if (method === 'draft' || method === 'saveDraft') {
            if (!conversations.has(params.sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
            const draft = drafts.get(params.sessionId) ?? { text: '', revision: 0 };
            if (method === 'draft') return draft;
            if (params.revision !== draft.revision) throw new Error('DRAFT_CONFLICT');
            const saved = { ...draft, text: params.text, revision: draft.revision + 1 };
            drafts.set(params.sessionId, saved);
            return saved;
          }
          if (method === 'saveInvitation') {
            const draft = drafts.get(params.sessionId);
            if (!draft?.invitation) throw new Error('INVALID_INPUT');
            const saved = { ...draft, invitation: params.invitation };
            drafts.set(params.sessionId, saved);
            return saved;
          }
          if (method === 'exportForm') {
            if (!conversations.has(params.sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
            if (!params.text.includes('แบบฟอร์ม')) throw new Error('DOCUMENT_TEMPLATE_NOT_FOUND');
            exports.push({ ...params });
            return { data: 'UEs=', name: 'แบบ.docx', font: 'TH SarabunIT๙' };
          }
          if (method === 'conversations')
            return [...conversations.keys()].map((id) => ({
              id,
              title: titles.get(id) ?? '',
              status: 'review',
              ...(drafts.get(id)?.text.trim() ? { hasDraft: true } : {}),
            }));
          if (method === 'editConversation') {
            if (!conversations.has(params.sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
            if (params.title) titles.set(params.sessionId, params.title);
            return {
              id: params.sessionId,
              title: titles.get(params.sessionId) ?? '',
              status: 'review',
              ...(params.pinned ? { pinned: true } : {}),
            };
          }
          if (method === 'deleteConversation') {
            if (!conversations.delete(params.sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
            return { ok: true };
          }
          if (method === 'feedback') {
            const message = conversations.get(params.sessionId)?.[params.index];
            if (message?.role !== 'assistant') throw new Error('INVALID_INPUT');
            return { rating: params.rating };
          }
          throw new Error('UNKNOWN_METHOD');
        }) as any,
      };
    },
  };
  return {
    driver,
    cancels,
    asks,
    exports,
    say(sessionId: string, text: string) {
      for (const listener of listeners) listener({ sessionId, type: 'delta', text });
    },
    /** As the runtime would: a request to the Manager during a run, such as a Google read. */
    host(method: string, params: unknown) {
      if (!host) throw new Error('no runtime is serving');
      return host(method, params);
    },
    answer(sessionId: string, text: string) {
      this.say(sessionId, text);
      settle(sessionId, { sessionId, status: 'review', answer: text, sources: ['hr-service-channels'] });
    },
  };
}
