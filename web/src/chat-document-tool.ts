import { requestedDocumentTool } from '../../harness/desktop/src/document-intent.ts';
import { isDocumentTool } from '../../packages/harness-core/src/document-context.ts';
import type { DocumentToolId } from '../../packages/harness-core/vendor/desktop/document-tools.ts';

type Message = { role: string; body: string };

/** Use Desktop's intent rules on the employee's requests, never on generated prose or attached examples. */
export function requestedChatDocumentTool(
  text: string,
  messages: readonly Message[],
): DocumentToolId | undefined {
  return requestedDocumentTool(
    text,
    messages.filter((message) => message.role === 'user').map((message) => message.body),
  );
}

/** Older chat drafts have no document-mode metadata; recover their layout from their own user turns. */
export function chatDocumentTool(
  explicit: unknown,
  messages: readonly Message[],
): DocumentToolId | undefined {
  if (isDocumentTool(explicit)) return explicit;
  const previous: string[] = [];
  let selected: DocumentToolId | undefined;
  for (const message of messages.slice(-1000)) {
    if (message.role !== 'user') continue;
    selected = requestedDocumentTool(message.body, previous) || selected;
    previous.push(message.body);
  }
  return selected;
}
