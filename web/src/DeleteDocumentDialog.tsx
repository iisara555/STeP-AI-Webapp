import { useRef, useState } from 'react';
import type { DocumentRecord } from '../../packages/harness-core/src/contracts.ts';
import type { ViewProps } from './App.tsx';
import { ErrorNotice, Modal, Swap } from './components.tsx';

export function DeleteDocumentDialog({
  file,
  cloud,
  host,
  tenant,
  refresh,
  fail,
  title = 'ลบเอกสาร',
  onClose,
}: Pick<ViewProps, 'host' | 'tenant' | 'refresh' | 'fail'> & {
  file: Pick<DocumentRecord, 'id' | 'name' | 'source_kind'>;
  cloud: boolean;
  /** The dialog's heading and its button; ผลงาน says ลบไฟล์, since most of what it lists are pictures and speech. */
  title?: string;
  onClose: (deleted: boolean) => void;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const cancel = () => {
    if (!pending.current) onClose(false);
  };
  const remove = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await host.call('document.delete', { tenant, id: file.id });
    } catch (error) {
      pending.current = false;
      setBusy(false);
      setError(error);
      return;
    }
    // Once the file is removed, close the dialog even if fetching a fresh list fails.
    await refresh().catch(fail);
    onClose(true);
  };
  return (
    <Modal title={title} onClose={cancel}>
      <p>
        {cloud
          ? `ลบ “${file.name}” ออกจาก Workspace ของคุณ`
          : `ลบ “${file.name}” และข้อมูลที่เตรียมไว้สำหรับค้นหาออกจาก STeP `}
        {file.source_kind === 'drive' && 'ต้นฉบับใน Google Drive จะยังอยู่'}
      </p>
      {error != null && <ErrorNotice error={error} onDismiss={() => setError(null)} />}
      <footer>
        <button type="button" onClick={cancel} disabled={busy}>
          ยกเลิก
        </button>
        <button type="button" className="danger" onClick={() => void remove()} disabled={busy}>
          <Swap busy={busy} label={title} busyLabel="กำลังลบ" />
        </button>
      </footer>
    </Modal>
  );
}
