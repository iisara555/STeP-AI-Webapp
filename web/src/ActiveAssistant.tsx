import { useEffect, useRef, useState } from 'react';
import type { ActiveAssistantState } from '@step/harness-core/contracts';
import { onForeground } from './foreground.ts';
import type { Host } from './host.ts';
import { Sparkles } from './icons.tsx';
import './morning-brief.css';

const day = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium' });
const moment = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const label = (item: ActiveAssistantState['suggestions'][number]) =>
  item.kind === 'overlap' ? 'นัดซ้อนกัน' : 'คำเชิญที่ยังไม่ได้ตอบ';
function eventText(event: ActiveAssistantState['suggestions'][number]['events'][number]) {
  const when = event.allDay
    ? `${day.format(new Date(event.start))} · ทั้งวัน`
    : moment.formatRange(new Date(event.start), new Date(event.end));
  return `${event.title || 'นัดไม่มีชื่อ'} · ${when}`;
}

export function ActiveAssistantCard({
  host,
  onError,
  onDraft,
}: {
  host: Host;
  onError: (error: unknown) => void;
  onDraft: (text: string) => void;
}) {
  const [state, setState] = useState<ActiveAssistantState>();
  const [busy, setBusy] = useState(false);
  const [drafted, setDrafted] = useState<string>();
  const version = useRef(0);
  const updating = useRef(false);
  useEffect(() => {
    let mounted = true;
    const refresh = async () => {
      if (updating.current) return;
      const request = ++version.current;
      const next = await host.call<ActiveAssistantState>('assistant.state').catch(() => undefined);
      if (mounted && request === version.current) setState(next);
    };
    void refresh();
    const unsubscribe = onForeground(refresh);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 60_000);
    return () => {
      mounted = false;
      unsubscribe();
      clearInterval(interval);
      version.current++;
    };
  }, [host]);
  async function update(action: string, input: Record<string, unknown>) {
    if (updating.current) return;
    updating.current = true;
    const request = ++version.current;
    setBusy(true);
    try {
      const next = await host.call<ActiveAssistantState>(action, input);
      if (request === version.current) setState(next);
    } catch (error) {
      if (request === version.current) onError(error);
    } finally {
      updating.current = false;
      if (request === version.current) setBusy(false);
    }
  }

  if (!state) return null;
  return (
    <section className="morning-brief active-assistant" aria-labelledby="active-assistant-title">
      <header>
        <h2 id="active-assistant-title">
          <Sparkles size={17} aria-hidden="true" />
          ผู้ช่วยของฉัน
        </h2>
        <span className="badge">{state.enabled ? 'Active' : 'พักอยู่'}</span>
      </header>
      <p>ตรวจ Google Calendar หลักทุกวันหลัง 08:30 น. ล่วงหน้า 7 วัน แม้ปิดแอป</p>
      {state.available ? (
        <div className="morning-brief-actions">
          <button
            type="button"
            className={state.enabled ? 'quiet' : 'primary'}
            disabled={busy}
            onClick={() => void update('assistant.setEnabled', { enabled: !state.enabled })}
          >
            {state.enabled ? 'พักการตรวจปฏิทิน' : 'อนุญาตให้อ่านปฏิทินทุกวัน'}
          </button>
        </div>
      ) : (
        <p>
          เปิดสิทธิ์อ่าน Calendar ใน <a href="/settings?tab=google">ตั้งค่า Google</a> เพื่อเริ่มใช้งาน
        </p>
      )}
      {state.enabled && (
        <>
          <p className="muted small" role="status">
            {state.lastCheck
              ? `ตรวจล่าสุด ${moment.format(new Date(state.lastCheck.at))}`
              : 'รอตรวจปฏิทินครั้งแรก'}
            {state.lastCheck?.outcome === 'partial' && ' · อ่านปฏิทินได้บางส่วน'}
            {state.lastCheck?.outcome === 'failed' && ' · อ่านปฏิทินไม่สำเร็จ'}
            {state.lastCheck?.outcome === 'complete' &&
              !state.suggestions.length &&
              ' · ไม่มีข้อเสนอที่รอติดตาม'}
          </p>
          <ul>
            {state.suggestions.map((item) => (
              <li key={item.id}>
                <div className="morning-brief-what">
                  <strong>{label(item)}</strong>
                  {item.events.map((event, index) => (
                    <small key={index}>{eventText(event)}</small>
                  ))}
                </div>
                <button
                  type="button"
                  className="quiet"
                  disabled={drafted === item.id}
                  onClick={() => {
                    setDrafted(item.id);
                    onDraft(
                      [
                        `ช่วยเสนอทางเลือกสำหรับรายการปฏิทินนี้ (${label(item)})`,
                        ...item.events.map((event) => `- ${eventText(event)}`),
                      ].join('\n'),
                    );
                  }}
                >
                  {drafted === item.id ? 'เพิ่มในร่างแล้ว' : 'ร่างคำขอให้ช่วยต่อ'}
                </button>
                <button
                  type="button"
                  className="quiet"
                  disabled={busy}
                  onClick={() => void update('assistant.dismiss', { id: item.id })}
                >
                  ซ่อน
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
