// The `memory` tool inside a Cloud Workspace runtime: the AI asks the Gateway to list, save, edit or forget the
// person's own memories (gateway/memory-tool.ts decides and records each change). This side only shapes the request.

export type MemoryHost = (params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

export const MEMORY_TOOL_INSTRUCTIONS = `
Personal memory (memory) is LIVE: the employee's own private memories reach you as memory_context. Keep them up to date without being asked. When the employee states a lasting preference about how they work (answer length, format, tone, how their documents should look) or a stable fact about their role or team's routine, or corrects you in a way that should hold next time, call memory(input=save, args={title, text, kind}) with a short Thai title and one or two Thai sentences; kind=preference for style, reference for stable facts, feedback for corrections. When a saved memory no longer holds, or the employee says so, call memory(input=update, args={id, text}) or memory(input=forget, args={id}); get ids with memory(input=list), also when they ask what you remember. Save only what the employee said or clearly confirmed: never your guesses, this task's content, figures, deadlines or progress, documents, other people's personal data, or secrets, and nothing they asked for "this time" only or asked you not to keep. At most two changes per answer; when the result lists a similar memory, update that one instead. After a change, say in one short Thai line what you remembered (for example "จำไว้แล้วว่าชอบสรุปเป็นตาราง"); the employee sees it under your answer and can undo it. A refused change means tell them they can add it themselves in the ความจำ page.`;

export const MEMORY_TOOL_OFF_INSTRUCTIONS = `
Saving personal memories is off for this run. If the employee asks you to remember something for next time, say you cannot save it from this chat and that they can add it in the ความจำ page or turn on "ให้ AI จดความจำเอง" in การตั้งค่า → ข้อมูลและความเป็นส่วนตัว. Never claim you saved it.`;

const ACTIONS = new Set(['list', 'save', 'update', 'forget']);
const KINDS = new Set(['preference', 'reference', 'feedback', 'project']);

/** One `memory` request: input or args.action names what to do; text may come in args.text or content. */
export async function memoryToolRequest(
  request: { input: string; content?: string; args?: Record<string, unknown> },
  sessionId: string,
  options: { memoryTool?: () => boolean; memoryHost?: MemoryHost; inPlanWorkflow?: () => boolean },
  signal: AbortSignal,
) {
  if (!options.memoryHost || !options.memoryTool?.()) throw new Error('MEMORY_TOOL_OFF');
  const a = request.args || {};
  const raw = (typeof a.action === 'string' && a.action.trim()) || request.input.trim() || 'list';
  const action = raw.toLowerCase();
  if (!ACTIONS.has(action)) throw new Error('INVALID_INPUT');
  // A plan is drafted read-only; memories change only while the work is carried out.
  if (action !== 'list' && options.inPlanWorkflow?.()) throw new Error('PLAN_MODE_BLOCKED');
  const text =
    typeof a.text === 'string' ? a.text : typeof request.content === 'string' ? request.content : undefined;
  const params: Record<string, unknown> = { sessionId, action };
  if (typeof a.id === 'string' && a.id.trim()) params.id = a.id.trim();
  if (typeof a.title === 'string' && a.title.trim()) params.title = a.title.trim().slice(0, 120);
  if (text !== undefined && text.trim()) {
    if (text.length > 4000) throw new Error('INVALID_INPUT');
    params.text = text.trim();
  }
  if (typeof a.kind === 'string') {
    if (!KINDS.has(a.kind)) throw new Error('INVALID_INPUT');
    params.kind = a.kind;
  }
  if ((action === 'update' || action === 'forget') && !params.id) throw new Error('INVALID_INPUT');
  if (action === 'save' && (a.id !== undefined || !params.title || !params.text))
    throw new Error('INVALID_INPUT');
  if (signal.aborted) throw new Error('CANCELLED');
  return options.memoryHost(params, signal);
}
