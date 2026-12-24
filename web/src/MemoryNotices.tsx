import { useEffect, useState } from 'react';
import { Brain } from 'lucide-react';
import type { Host, MemoryChange } from './host.ts';

const VERB: Record<MemoryChange['action'], string> = {
  save: 'จำไว้แล้ว',
  update: 'แก้ความจำแล้ว',
  forget: 'ลืมแล้ว',
};
/** Lines kept on screen; older changes of the conversation stay in the ความจำ page. */
const SHOWN = 3;

/**
 * What the AI changed in the person's own memories during this conversation (docs/memory-tool.md): one quiet line
 * each, under the answers, with undo. Only the title shows; the memory's text stays in the ความจำ page.
 */
export function MemoryNotices({
  host,
  conversationId,
  onOpenMemories,
  onError,
}: {
  host: Host;
  conversationId: string;
  onOpenMemories: () => void;
  onError: (error: unknown) => void;
}) {
  const [changes, setChanges] = useState<MemoryChange[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setChanges([]);
    const load = () =>
      host.call<MemoryChange[]>('memory.changes', { id: conversationId }).then(
        (rows) => alive && setChanges(Array.isArray(rows) ? rows : []),
        () => {},
      );
    void load();
    const off = host.watchEvents?.((event) => {
      if (event.type === 'memory' && event.sessionId === conversationId) void load();
    });
    return () => {
      alive = false;
      off?.();
    };
  }, [host, conversationId]);
  if (!changes.length) return null;
  const shown = changes.slice(0, SHOWN).reverse();
  return (
    <ul className="memory-notices" aria-label="ความจำที่ AI จด">
      {shown.map((c) => (
        <li key={c.id} className={c.undone ? 'undone' : undefined}>
          <Brain size={14} aria-hidden="true" />
          <button type="button" className="memory-notice-action" onClick={onOpenMemories}>
            {c.undone ? 'เลิกทำแล้ว' : VERB[c.action]} · {c.title}
          </button>
          {!c.undone && (
            <button
              type="button"
              className="memory-notice-action"
              disabled={busy === c.id}
              onClick={async () => {
                setBusy(c.id);
                try {
                  const done = await host.call<MemoryChange>('memory.undo', { id: c.id });
                  setChanges((rows) =>
                    rows.map((r) => (r.id === c.id ? { ...r, ...done, undone: true } : r)),
                  );
                } catch (error) {
                  onError(error);
                } finally {
                  setBusy(null);
                }
              }}
            >
              เลิกทำ
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Settings › ข้อมูลและความเป็นส่วนตัว: whether the AI may keep this person's memories by itself. */
export function MemoryAutoSwitch({ host, onError }: { host: Host; onError: (error: unknown) => void }) {
  const [state, setState] = useState<{ available: boolean; on: boolean }>();
  useEffect(() => {
    let alive = true;
    host
      .call<{ available: boolean; on: boolean }>('memory.auto', {})
      .then((next) => alive && setState(next))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [host]);
  if (!state?.available) return null;
  return (
    <label className="checkbox-row">
      <input
        type="checkbox"
        role="switch"
        checked={state.on}
        onChange={async (e) => {
          const on = e.target.checked,
            before = state.on;
          setState({ available: true, on });
          try {
            await host.call('memory.autoSet', { on });
          } catch (error) {
            setState({ available: true, on: before });
            onError(error);
          }
        }}
      />
      <span>ให้ AI จดความจำเองระหว่างคุย</span>
    </label>
  );
}
