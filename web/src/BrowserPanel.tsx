// The chat's web panel: the pages the assistant opened for this conversation on the organization's server (Desktop's
// Web tab), refreshed while it works, and "ควบคุมเอง" for the employee to click and type on the page themselves,
// for a sign-in or a CAPTCHA. Shown only when the task browser is on and a tab is open (docs/browser-actions.md).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Globe, Hand, X } from 'lucide-react';
import type { Host } from './host.ts';
import { VaultPrompt, type VaultPromptView } from './VaultPrompt.tsx';
import './browser-panel.css';

type Tab = { tab: string; url: string; title: string; origin: string; busy: boolean };
const WIDTH = 1280;
const HEIGHT = 800;
// Keys sent as keys; everything else typed goes to the page as text (Thai input included).
const KEYS = new Set([
  'Enter',
  'Tab',
  'Backspace',
  'Delete',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export function BrowserPanel({
  host,
  sessionId,
  working,
}: {
  host: Host;
  sessionId: string;
  working: boolean;
}) {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [current, setCurrent] = useState<string>('');
  const [picture, setPicture] = useState<string>('');
  const [control, setControl] = useState(false);
  const [open, setOpen] = useState(true);
  const [failed, setFailed] = useState(false);
  // The Vault form the Gateway is waiting on (its PIN, a sign-in to save, a code); one closed here stays closed.
  const [vault, setVault] = useState<VaultPromptView | undefined>();
  const [answered, setAnswered] = useState('');
  const keys = useRef<HTMLInputElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const refreshSoon = useRef<() => void>(() => {});

  // Which tabs this conversation has: often while the assistant works, rarely otherwise.
  useEffect(() => {
    let live = true;
    const read = async () => {
      try {
        const result = await host.call<{ enabled: boolean; tabs: Tab[]; vault?: VaultPromptView }>(
          'browser.tabs',
          { sessionId },
        );
        if (!live) return;
        const list = result.enabled ? result.tabs : [];
        setTabs(list);
        setVault(result.enabled ? result.vault : undefined);
        setCurrent((tab) => (list.some((t) => t.tab === tab) ? tab : (list[0]?.tab ?? '')));
      } catch {
        if (live) setTabs([]);
      }
    };
    void read();
    const timer = setInterval(read, working || control ? 3_000 : 15_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [host, sessionId, working, control]);

  // The picture of the page: about once a second while someone is watching it change.
  useEffect(() => {
    if (!current || !open) return;
    let live = true;
    let url = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const shoot = async () => {
      clearTimeout(timer);
      try {
        const blob = await host.call<Blob>('browser.screenshot', { sessionId, tab: current });
        if (!live) return;
        const next = URL.createObjectURL(blob);
        if (url) URL.revokeObjectURL(url);
        url = next;
        setPicture(next);
        setFailed(false);
      } catch {
        if (live) setFailed(true);
      }
      if (live) timer = setTimeout(shoot, working || control ? 1_000 : 6_000);
    };
    refreshSoon.current = () => {
      clearTimeout(timer);
      timer = setTimeout(shoot, 250);
    };
    void shoot();
    return () => {
      live = false;
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
      refreshSoon.current = () => {};
    };
  }, [host, sessionId, current, open, working, control]);

  const send = useCallback(
    async (event: Record<string, unknown>) => {
      if (!current) return;
      await host.call('browser.input', { sessionId, tab: current, event }).catch(() => {});
      refreshSoon.current();
    },
    [host, sessionId, current],
  );

  useEffect(() => {
    if (control) keys.current?.focus();
  }, [control]);

  const prompt =
    vault && vault.id !== answered ? (
      <VaultPrompt
        key={vault.id}
        host={host}
        sessionId={sessionId}
        prompt={vault}
        onDone={() => {
          setAnswered(vault.id);
          setControl(false);
          refreshSoon.current();
        }}
      />
    ) : null;
  if (!tabs.length) return prompt;
  const tab = tabs.find((t) => t.tab === current) ?? tabs[0];

  const click = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!control || !image.current) return;
    const box = image.current.getBoundingClientRect();
    const x = Math.round(((e.clientX - box.left) / box.width) * WIDTH);
    const y = Math.round(((e.clientY - box.top) / box.height) * HEIGHT);
    void send({ type: 'click', x: Math.max(0, Math.min(WIDTH, x)), y: Math.max(0, Math.min(HEIGHT, y)) });
    keys.current?.focus();
  };

  return (
    <section className="browser-panel" aria-label="หน้าเว็บที่ผู้ช่วยเปิด">
      {prompt}
      <header className="browser-panel-bar">
        <Globe size={14} aria-hidden />
        {tabs.length > 1 ? (
          <select
            className="browser-panel-tabs"
            value={tab.tab}
            onChange={(e) => setCurrent(e.target.value)}
            aria-label="แท็บ"
          >
            {tabs.map((t) => (
              <option key={t.tab} value={t.tab}>
                {t.title || hostOf(t.url)}
              </option>
            ))}
          </select>
        ) : (
          <button
            type="button"
            className="browser-panel-title"
            onClick={() => setOpen((v) => !v)}
            title={tab.url}
          >
            {tab.title || hostOf(tab.url)}
            <span className="muted"> · {hostOf(tab.url)}</span>
          </button>
        )}
        <span className="browser-panel-spacer" />
        {open && (
          <button
            type="button"
            className={control ? 'browser-panel-btn active' : 'browser-panel-btn'}
            aria-pressed={control}
            onClick={() => setControl((v) => !v)}
          >
            <Hand size={14} aria-hidden />
            {control ? 'คืนให้ผู้ช่วย' : 'ควบคุมเอง'}
          </button>
        )}
        <button
          type="button"
          className="browser-panel-btn icon"
          aria-label="ปิดแท็บนี้"
          onClick={() => {
            setControl(false);
            void host.call('browser.close', { sessionId, tab: tab.tab }).finally(() => {
              setTabs((list) => list.filter((t) => t.tab !== tab.tab));
            });
          }}
        >
          <X size={14} aria-hidden />
        </button>
      </header>
      {open && (
        <div className={control ? 'browser-panel-view control' : 'browser-panel-view'}>
          {picture ? (
            <img
              ref={image}
              src={picture}
              alt={`หน้าเว็บ ${hostOf(tab.url)}`}
              onClick={click}
              onWheel={(e) => control && void send({ type: 'scroll', dy: Math.round(e.deltaY) })}
              draggable={false}
            />
          ) : (
            <div className="browser-panel-empty muted">{failed ? 'ยังแสดงหน้าเว็บไม่ได้' : 'กำลังเปิด…'}</div>
          )}
          {control && (
            <>
              <input
                ref={keys}
                className="browser-panel-keys"
                aria-label="พิมพ์ลงหน้าเว็บ"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  const key = e.shiftKey && e.key === 'Tab' ? 'Shift+Tab' : e.key;
                  if (KEYS.has(e.key)) {
                    e.preventDefault();
                    void send({ type: 'key', key });
                  }
                }}
                onInput={(e) => {
                  const input = e.currentTarget;
                  if ((e.nativeEvent as InputEvent).isComposing) return;
                  const text = input.value;
                  input.value = '';
                  if (text) void send({ type: 'text', text: text.slice(0, 500) });
                }}
                onCompositionEnd={(e) => {
                  const input = e.currentTarget;
                  const text = input.value;
                  input.value = '';
                  if (text) void send({ type: 'text', text: text.slice(0, 500) });
                }}
              />
              <p className="browser-panel-note muted">
                คลิกและพิมพ์บนภาพได้เลย ผู้ช่วยไม่เห็นสิ่งที่คุณพิมพ์
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
