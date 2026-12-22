import { useEffect, useState } from 'react';
import type { Host } from './host.ts';
import type { LearningEntry, LearningKind } from './LearningPanel.tsx';
import { Check, Sparkles, X } from './icons.tsx';

const KIND_CHIPS: Record<LearningKind, string> = {
  preference: 'ความชอบ',
  style: 'สไตล์',
  procedure: 'ขั้นตอน',
  routing_hint: 'เครื่องมือ/Skill',
};

/**
 * Compact 1-click in-chat approval card for pending governed learning proposals.
 * Never activates anything automatically; users explicitly approve, reject, or snooze for this session.
 * Skips network fetches until `refreshKey > 0` so initial home load stays fast.
 */
export function LearningSuggestionCard({
  host,
  enabled,
  refreshKey,
  onOpenMemories,
  onError,
}: {
  host: Host;
  enabled: boolean;
  refreshKey: number;
  onOpenMemories: () => void;
  onError: (error: unknown) => void;
}) {
  const [items, setItems] = useState<LearningEntry[]>([]);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || refreshKey <= 0) return;
    let alive = true;
    void host
      .call<{ items: LearningEntry[] }>('learning.list', {})
      .then((res) => {
        if (!alive) return;
        setItems((res.items ?? []).filter((entry) => entry.status === 'pending'));
      })
      .catch(() => {
        // Non-blocking hint card: never interrupt chatting if background check fails.
      });
    return () => {
      alive = false;
    };
  }, [enabled, host, refreshKey]);

  const visible = items.filter((entry) => !hiddenIds.has(entry.id));
  const current = visible[0];
  if (!enabled || !current) return null;

  const act = async (action: 'approve' | 'reject') => {
    setBusyId(current.id);
    try {
      await host.call('learning.update', { id: current.id, action });
      setItems((prev) => prev.filter((entry) => entry.id !== current.id));
    } catch (error) {
      onError(error);
    } finally {
      setBusyId(null);
    }
  };

  const extra = visible.length - 1;
  return (
    <section className="learning-chat-card" aria-label="ข้อเสนอเรียนรู้ใหม่">
      <div className="learning-chat-head">
        <span className="learning-chat-badge">
          <Sparkles size={13} aria-hidden="true" />
          ข้อเสนอเรียนรู้ใหม่
          {extra > 0 && <small className="muted">+{extra}</small>}
        </span>
        <span className="learning-kind-chip">{KIND_CHIPS[current.kind]}</span>
        <button
          type="button"
          className="icon-button"
          aria-label="ซ่อนข้อเสนอนี้ไว้ก่อน"
          title="ไว้ตรวจทีหลังในหน้าความทรงจำ"
          disabled={busyId === current.id}
          onClick={() =>
            setHiddenIds((prev) => {
              const next = new Set(prev);
              next.add(current.id);
              return next;
            })
          }
        >
          <X size={14} />
        </button>
      </div>
      <p className="learning-chat-rule">{current.rule}</p>
      <div className="learning-chat-foot">
        <small className="muted">ยังไม่มีผลจนกว่าคุณจะกดอนุมัติ</small>
        <div className="learning-chat-actions">
          <button type="button" className="quiet" onClick={onOpenMemories}>
            จัดการทั้งหมด
          </button>
          <button
            type="button"
            className="quiet"
            disabled={busyId === current.id}
            onClick={() => void act('reject')}
          >
            ไม่ใช้
          </button>
          <button
            type="button"
            className="primary"
            disabled={busyId === current.id}
            onClick={() => void act('approve')}
          >
            <Check size={13} aria-hidden="true" />
            อนุมัติ
          </button>
        </div>
      </div>
    </section>
  );
}
