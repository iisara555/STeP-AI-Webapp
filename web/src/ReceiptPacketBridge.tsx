import { useCallback, useEffect, useRef, useState } from 'react';
import { ReceiptPacketApp } from '../../harness/desktop/src/receipt-packet-app.tsx';
import type { CaseChatApi } from '../../harness/desktop/src/claim-case-chat.tsx';
import type { ReviewedReceipt } from '../../harness/desktop/src/receipt-packet.ts';
import type { Connection, Session } from '../../harness/desktop/src/types.ts';
import type { Host } from './host.ts';

type PickedFile = { name: string; bytes: Uint8Array };

/** The page's own buttons that add evidence. Their tap opens the file picker (see `openPicker`). */
const ADD_BUTTONS = new Set(['แนบหลักฐานในเครื่อง', 'เพิ่มเอกสาร']);

type PacketEvent = { type: string; text?: string; sessionId?: string };

export function ReceiptPacketBridge({
  active,
  host,
  review,
  reviewedDocumentId,
  aiName,
  onOpenAiSettings,
  onError,
}: {
  active: boolean;
  host: Host;
  review?: ReviewedReceipt;
  reviewedDocumentId?: string;
  aiName: string;
  onOpenAiSettings: () => void;
  onError: (err: unknown) => void;
}) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [toast, setToast] = useState<{ text: string; tone: string } | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const pickerResolve = useRef<((files: PickedFile[] | null) => void) | null>(null);
  const picking = useRef<Promise<PickedFile[] | null> | null>(null);
  const listeners = useRef(new Set<(event: PacketEvent) => void>());

  const refreshSessions = useCallback(async () => {
    try {
      const rows = await host.call<Session[]>('claimChat.list');
      setSessions(Array.isArray(rows) ? rows : []);
    } catch {
      // Ignore transient refresh failures.
    }
  }, [host]);

  useEffect(() => {
    if (!active) return;
    void refreshSessions();
  }, [active, refreshSessions]);

  useEffect(() => {
    const off = host.watchEvents?.((event) => {
      if (event.type === 'run') void refreshSessions();
      listeners.current.forEach((cb) => cb(event));
    });
    return () => off?.();
  }, [host, refreshSessions]);

  const notify = useCallback((text: string, tone: 'info' | 'success' | 'error' = 'info') => {
    setToast({ text, tone });
    setTimeout(() => {
      setToast((current) => (current?.text === text ? null : current));
    }, 4500);
  }, []);

  const settlePicker = useCallback((files: PickedFile[] | null) => {
    const resolve = pickerResolve.current;
    pickerResolve.current = null;
    resolve?.(files);
  }, []);

  /**
   * Opens the file picker inside the tap itself. The page saves the case before it asks for files, and iPhone
   * ignores a picker opened after that wait: the page then waited for files that never came, with every control
   * locked.
   */
  const openPicker = useCallback(() => {
    settlePicker(null);
    picking.current = new Promise((resolve) => {
      pickerResolve.current = resolve;
      filePicker.current?.click();
    });
    return picking.current;
  }, [settlePicker]);

  useEffect(() => {
    const input = filePicker.current;
    // Closing the picker without a file ends the wait. A tap on the page also does: it can only happen once the
    // picker is gone, and covers browsers that never say it was closed.
    const closed = () => settlePicker(null);
    input?.addEventListener('cancel', closed);
    window.addEventListener('pointerdown', closed, true);
    return () => {
      input?.removeEventListener('cancel', closed);
      window.removeEventListener('pointerdown', closed, true);
      closed();
    };
  }, [settlePicker]);

  const call = useCallback(
    async (method: string, input: any = {}) => {
      switch (method) {
        case 'receiptPacketAdd': {
          if (Array.isArray(input?.files)) {
            return host.call('receiptPacketAdd', input);
          }
          const waiting = picking.current ?? openPicker();
          const picked = await waiting;
          if (picking.current === waiting) picking.current = null;
          if (!picked?.length) return null;
          return host.call('receiptPacketAdd', {
            id: input.id,
            revision: input.revision,
            files: picked,
          });
        }
        case 'receiptPacketAddReview': {
          if (!reviewedDocumentId) {
            const err = new Error('PACKET_REVIEW_STALE');
            onError(err);
            throw err;
          }
          return host.call('receiptPacketAddReview', {
            ...input,
            documentId: reviewedDocumentId,
          });
        }
        case 'toolBrowser': {
          if (typeof input?.url === 'string' && /^https?:\/\//i.test(input.url)) {
            window.open(input.url, '_blank', 'noopener,noreferrer');
          }
          return { ok: true };
        }
        case 'reveal':
        case 'artifactOpen':
          return null;
        case 'cancel':
          return host.call('claimChat.cancel', { id: input.id });
        default:
          return host.call(method, input);
      }
    },
    [host, reviewedDocumentId, onError, openPicker],
  );

  const onEvent = useCallback((callback: (event: PacketEvent) => void) => {
    listeners.current.add(callback);
    return () => {
      listeners.current.delete(callback);
    };
  }, []);

  const chat: CaseChatApi = {
    sessions,
    aiName: aiName || 'AI ขององค์กร',
    connections: [
      {
        id: 'organization',
        provider: 'compatible',
        mode: 'api',
        label: aiName || 'AI ขององค์กร',
        model: aiName || 'STeP Cloud Workspace',
        ready: true,
      } as Connection,
    ],
    connectionId: 'organization',
    openAiSettings: onOpenAiSettings,
    refresh: refreshSessions,
    open: async (packetId, title) => {
      const id = await host.call<string>('claimChat.open', { packetId, title });
      await refreshSessions();
      return id;
    },
    send: async (id, text, sourceText) => {
      const existing = sessions.find((s) => s.id === id);
      setSessions((list) =>
        list.map((s) =>
          s.id === id
            ? {
                ...s,
                status: 'running',
                messages: [...s.messages, { role: 'user', text, at: new Date().toISOString() }],
              }
            : s,
        ),
      );
      await host.call('claimChat.send', {
        id,
        text,
        sourceText,
        packetId: existing?.claimPacketId || '',
      });
      return true;
    },
  };

  return (
    <div
      className="receipt-packet-bridge"
      onClickCapture={(event) => {
        const button = (event.target as Element).closest('button');
        if (button && !button.disabled && ADD_BUTTONS.has(button.textContent?.trim() ?? ''))
          void openPicker();
      }}
    >
      {toast && (
        <div
          className={`packet-toast ${toast.tone === 'error' ? 'error-note' : 'success-notice'}`}
          role="status"
        >
          {toast.text}
        </div>
      )}
      <input
        ref={filePicker}
        type="file"
        hidden
        multiple
        accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
        aria-label="เลือกไฟล์เพิ่มในชุดเอกสาร"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (!files.length) return settlePicker(null);
          if (!pickerResolve.current) return notify('ยังไม่ได้เพิ่มไฟล์ กดแนบอีกครั้ง', 'error');
          void Promise.all(
            files.map(async (file) => ({
              name: file.name,
              bytes: new Uint8Array(await file.arrayBuffer()),
            })),
          ).then(settlePicker, () => {
            settlePicker(null);
            notify('เปิดไฟล์นี้ไม่ได้ ลองเลือกใหม่', 'error');
          });
        }}
      />
      <ReceiptPacketApp
        active={active}
        call={call}
        review={review}
        notify={notify}
        chat={chat}
        onEvent={onEvent}
      />
    </div>
  );
}
