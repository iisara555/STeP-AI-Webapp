import { useState } from 'react';
import { DraftDiffView } from '../../harness/desktop/src/draft-diff-view.tsx';
import type { Conversation } from '../../packages/harness-core/src/contracts.ts';
import type { Host } from './host.ts';
import { Skeleton } from './components.tsx';

type Version = { text: string; document?: Conversation['draft_document'] };

export function DraftHistory({
  session,
  host,
  draft,
  onRestore,
}: {
  session: Conversation;
  host: Host;
  draft: string;
  onRestore: (version: Version) => void;
}) {
  const [selected, setSelected] = useState<{ revision: number; value: Version }>();
  const [pending, setPending] = useState<number>();
  const [error, setError] = useState(false);
  const compare = async (revision: number) => {
    setError(false);
    setPending(revision);
    try {
      setSelected({
        revision,
        value: await host.call<Version>('session.draftVersion', { id: session.id, revision }),
      });
    } catch {
      setSelected(undefined);
      setError(true);
    } finally {
      setPending(undefined);
    }
  };

  return (
    <section className="draft-history" aria-label="ประวัติเวอร์ชัน">
      {session.draft_versions?.length ? (
        <label>
          เทียบกับร่างปัจจุบัน
          <select
            aria-label="เลือกเวอร์ชัน"
            disabled={pending !== undefined}
            value={pending ?? selected?.revision ?? ''}
            onChange={(event) => void compare(Number(event.target.value))}
          >
            <option value="" disabled>
              เลือกเวอร์ชัน
            </option>
            {session.draft_versions.map(({ revision, at }) => (
              <option key={revision} value={revision}>
                เวอร์ชัน {revision} ({new Date(at).toLocaleString('th-TH')})
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="muted">ยังไม่มีเวอร์ชันก่อนหน้า</p>
      )}
      {pending !== undefined && <Skeleton label="กำลังโหลดเวอร์ชัน" />}
      {error && <p role="alert">เปิดเวอร์ชันนี้ไม่ได้ กรุณาลองอีกครั้ง</p>}
      {selected && pending === undefined && (
        <>
          <DraftDiffView before={draft} after={selected.value.text} emptyLabel="ไม่มีข้อความที่ต่างกัน" />
          <button type="button" className="quiet" onClick={() => onRestore(selected.value)}>
            ใช้เป็นร่างปัจจุบัน
          </button>
        </>
      )}
    </section>
  );
}
