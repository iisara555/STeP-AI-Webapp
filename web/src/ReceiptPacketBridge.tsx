import { useCallback, useEffect, useRef, useState } from 'react';
import { ReceiptPacketApp } from '../../harness/desktop/src/receipt-packet-app.tsx';
import type { CaseChatApi } from '../../harness/desktop/src/claim-case-chat.tsx';
import type { ReviewedReceipt } from '../../harness/desktop/src/receipt-packet.ts';
import type { Connection, Session } from '../../harness/desktop/src/types.ts';
import type { Host } from './host.ts';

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
  const pickerResolve = useRef<((files: { name: string; bytes: Uint8Array }[] | null) => void) | null>(null);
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

  const pickFiles = () =>
    new Promise<{ name: string; bytes: Uint8Array }[] | null>((resolve) => {
      pickerResolve.current = resolve;
      filePicker.current?.click();
    });

  const call = useCallback(
    async (method: string, input: any = {}) => {
      switch (method) {
        case 'receiptPacketAdd': {
          if (Array.isArray(input?.files)) {
            return host.call('receiptPacketAdd', input);
          }
          const picked = await pickFiles();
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
    [host, reviewedDocumentId, onError],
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
    <div className="receipt-packet-bridge">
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
          const resolve = pickerResolve.current;
          pickerResolve.current = null;
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (!resolve) return;
          if (!files.length) return resolve(null);
          void Promise.all(
            files.map(async (file) => ({
              name: file.name,
              bytes: new Uint8Array(await file.arrayBuffer()),
            })),
          ).then(resolve, () => resolve(null));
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
