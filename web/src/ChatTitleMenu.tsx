import type { ChatMessage, Conversation } from '../../packages/harness-core/src/contracts.ts';
import { pageAvailable } from './gateway.ts';
import { saveBlob } from './host.ts';
import { Brain, CalendarClock, Copy, Download, Trash2 } from './icons.tsx';
import type { Page } from './routes.ts';

/** The task title's menu (ตัวเลือกงานนี้): copy the task, save the conversation, memory, schedules and delete. */
export function ChatTitleMenu({
  cloud,
  session,
  messages,
  draft,
  assistant,
  forkDisabled,
  onFork,
  onOpenPage,
  onDelete,
  onClose,
}: {
  cloud: boolean;
  session: Conversation;
  messages: ChatMessage[];
  draft: string;
  /** The assistant's name, for the Markdown export's headings. */
  assistant: string;
  forkDisabled?: boolean;
  onFork: () => void;
  onOpenPage: (page: Page) => void;
  /** Asks to confirm deleting the task. */
  onDelete: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <button className="menu-backdrop" tabIndex={-1} aria-hidden="true" onClick={onClose} />
      <div
        className="title-menu"
        role="menu"
        aria-label="ตัวเลือกงานนี้"
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        {cloud && (
          <button role="menuitem" autoFocus disabled={forkDisabled} onClick={onFork}>
            <Copy size={15} />
            ทำสำเนาเป็นงานใหม่
          </button>
        )}
        <button
          role="menuitem"
          autoFocus={!cloud}
          onClick={() => {
            onClose();
            saveBlob(
              new Blob(
                [
                  messages
                    .map((m) => `## ${m.role === 'user' ? 'คุณ' : assistant}\n\n${m.body}`)
                    .join('\n\n'),
                ],
                { type: 'text/markdown;charset=utf-8' },
              ),
              'บทสนทนา.md',
            );
          }}
        >
          <Download size={15} />
          ส่งออก Markdown
        </button>
        <button
          role="menuitem"
          onClick={() => {
            onClose();
            saveBlob(
              new Blob(
                [
                  JSON.stringify(
                    {
                      title: session.title,
                      messages: messages.map((m) => ({
                        role: m.role,
                        text: m.body,
                        ...(m.created_at ? { at: m.created_at } : {}),
                      })),
                      draft,
                    },
                    null,
                    2,
                  ),
                ],
                { type: 'application/json;charset=utf-8' },
              ),
              'บทสนทนา.json',
            );
          }}
        >
          <Download size={15} />
          บันทึกบทสนทนาเป็นไฟล์
        </button>
        <hr />
        {pageAvailable('memory') && (
          <button
            role="menuitem"
            onClick={() => {
              onClose();
              onOpenPage('memory');
            }}
          >
            <Brain size={15} />
            ความจำ
          </button>
        )}
        {pageAvailable('schedules') && (
          <button
            role="menuitem"
            title="ตั้งให้ผู้ช่วยทำงานซ้ำตามเวลา เช่น ทุกเช้าวันทำงาน"
            onClick={() => {
              onClose();
              onOpenPage('schedules');
            }}
          >
            <CalendarClock size={15} />
            งานตั้งเวลา
          </button>
        )}
        <hr />
        <button
          role="menuitem"
          className="titlebar-danger"
          onClick={() => {
            onClose();
            onDelete();
          }}
        >
          <Trash2 size={15} />
          ลบงานนี้
        </button>
      </div>
    </>
  );
}
