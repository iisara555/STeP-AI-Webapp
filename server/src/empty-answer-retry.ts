// Retry once only when no answer text was emitted, supporting the current and next Harness pin.
// DeepSeek through the org AI gateway sometimes closes a normal stream with reasoning only and no answer text; the
// same request a moment later answers. Without this, one empty reply failed the whole run.
import type {
  ProviderAdapter,
  ProviderContext,
  TokenCount,
} from '../../harness/desktop/electron/providers.ts';
import { combineUsage } from '../../harness/desktop/electron/usage.ts';

export const EMPTY_ANSWER_CODE = 'PROVIDER_EMPTY_RESPONSE';
const LEGACY_EMPTY_CODE = 'PROVIDER_STREAM_INCOMPLETE';
const ZERO: TokenCount = { input: 0, output: 0, total: 0 };

export function emptyAnswerRetryAdapter(
  inner: ProviderAdapter,
  options: { retries?: number; onRetry?: (attempt: number) => void } = {},
): ProviderAdapter {
  const retries = options.retries ?? 1;
  return {
    async run(prompt, connection, context: ProviderContext) {
      // Usage of failed attempts is still billed, so it stays in what the run reports.
      let spent: TokenCount = ZERO;
      for (let attempt = 0; ; attempt++) {
        let shown = 0;
        let emitted = false;
        let ranTools = false;
        let observed: TokenCount = ZERO;
        const attemptContext: ProviderContext = {
          ...context,
          emit: (text: string) => {
            shown += text.length;
            if (text.length) emitted = true;
            context.emit(text);
          },
          discard: context.discard
            ? (count: number) => {
                const removed = Math.min(count, shown);
                if (removed <= 0) return;
                shown -= removed;
                context.discard!(removed);
              }
            : undefined,
          ...(context.nativeToolCall
            ? {
                nativeToolCall: (call: { name: string; arguments: string }, signal: AbortSignal) => {
                  ranTools = true;
                  return context.nativeToolCall!(call, signal);
                },
              }
            : {}),
          onUsage: (usage: TokenCount) => {
            observed = combineUsage(observed, usage, 'max');
            context.onUsage?.(combineUsage(spent, observed));
          },
        };
        try {
          return await inner.run(prompt, connection, attemptContext);
        } catch (error) {
          const empty =
            error instanceof Error &&
            (error.message === EMPTY_ANSWER_CODE || error.message === LEGACY_EMPTY_CODE);
          // Older pins used STREAM_INCOMPLETE for empty responses too. Never retry a visible partial response,
          // even if a discard hook exists or the adapter already discarded that text. Nor one whose native tool loop
          // already ran tools: asking the same prompt here would run them twice, while the engine's own retry of this
          // code continues from their results.
          if (!empty || emitted || ranTools || attempt >= retries || context.signal.aborted) throw error;
          spent = combineUsage(spent, observed);
          options.onRetry?.(attempt + 1);
        }
      }
    },
  };
}
