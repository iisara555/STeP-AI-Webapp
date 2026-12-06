// Ask the AI once more when its answer arrived empty or cut off (PROVIDER_STREAM_INCOMPLETE).
// DeepSeek through the org AI gateway sometimes closes a normal stream with reasoning only and no answer text; the
// same request a moment later answers. Without this, one empty reply failed the whole run.
import type {
  ProviderAdapter,
  ProviderContext,
  TokenCount,
} from '../../harness/desktop/electron/providers.ts';
import { combineUsage } from '../../harness/desktop/electron/usage.ts';

export const EMPTY_ANSWER_CODE = 'PROVIDER_STREAM_INCOMPLETE';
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
        let observed: TokenCount = ZERO;
        const attemptContext: ProviderContext = {
          ...context,
          emit: (text: string) => {
            shown += text.length;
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
          onUsage: (usage: TokenCount) => {
            observed = combineUsage(observed, usage, 'max');
            context.onUsage?.(combineUsage(spent, observed));
          },
        };
        try {
          return await inner.run(prompt, connection, attemptContext);
        } catch (error) {
          const empty = error instanceof Error && error.message === EMPTY_ANSWER_CODE;
          // Text already shown is taken back first; where the run cannot take it back, a retry would repeat it.
          const clean = shown === 0 || Boolean(context.discard);
          if (!empty || !clean || attempt >= retries || context.signal.aborted) throw error;
          attemptContext.discard?.(shown);
          spent = combineUsage(spent, observed);
          options.onRetry?.(attempt + 1);
        }
      }
    },
  };
}
