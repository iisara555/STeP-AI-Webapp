// Hardened HTML / SVG preview frame (SEC-006):
// Defaults to Static Preview (sandbox="", script-src 'none', connect-src 'none').
// Optional Interactive Preview runs ONLY when VITE_HTML_SANDBOX_ORIGIN points to a distinct origin,
// Trusted wrapper has its dedicated origin; only its opaque child runs untrusted HTML.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildInteractiveHtmlDocument,
  buildStaticHtmlDocument,
  resolveSandboxOrigin,
  sanitizeStaticSvgStrict,
} from './html-sandbox.ts';

type Mode = 'static' | 'interactive' | 'code';

export function HtmlPreviewFrame({
  language,
  code,
  untrusted = false,
}: {
  language: 'html' | 'svg';
  code: string;
  untrusted?: boolean;
}) {
  const [mode, setMode] = useState<Mode>('static');
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const sandboxOrigin = useMemo(() => {
    if (untrusted || language !== 'html') return null;
    const configured = (import.meta as { env?: Record<string, string | undefined> }).env
      ?.VITE_HTML_SANDBOX_ORIGIN;
    const appOrigin = typeof window !== 'undefined' ? window.location.origin : undefined;
    return resolveSandboxOrigin(configured, appOrigin);
  }, [language, untrusted]);

  const staticDoc = useMemo(() => {
    const markup = language === 'svg' ? sanitizeStaticSvgStrict(code) : code;
    return buildStaticHtmlDocument(markup);
  }, [code, language]);

  const interactiveDoc = useMemo(
    () => (mode === 'interactive' && sandboxOrigin ? buildInteractiveHtmlDocument(code) : ''),
    [code, mode, sandboxOrigin],
  );

  const send = useCallback(() => {
    if (mode !== 'interactive' || !sandboxOrigin || !interactiveDoc) return;
    // Target the trusted wrapper's exact origin. Never send artifact contents with a wildcard.
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'step-render-html', html: interactiveDoc },
      sandboxOrigin,
    );
  }, [interactiveDoc, mode, sandboxOrigin]);
  useEffect(() => {
    send();
  }, [send]);

  const label = language === 'svg' ? 'SVG (Static Preview)' : 'HTML Preview';

  return (
    <div className="html-sandbox-card" data-testid="html-sandbox-frame">
      <div className="html-sandbox-bar">
        <span className="html-sandbox-title">{label}</span>
        <div className="html-sandbox-actions">
          <button
            type="button"
            className={mode === 'static' ? 'quiet active' : 'quiet'}
            onClick={() => setMode('static')}
          >
            ดูแบบปลอดภัย (Static)
          </button>
          {language === 'html' && !untrusted && (
            <button
              type="button"
              className={mode === 'interactive' ? 'quiet active' : 'quiet'}
              disabled={!sandboxOrigin}
              title={
                sandboxOrigin
                  ? 'รันแบบโต้ตอบใน Sandbox แยก Origin (ปิดเครือข่ายและคุกกี้)'
                  : 'ต้องตั้งค่า VITE_HTML_SANDBOX_ORIGIN เป็นโดเมนแยกก่อนจึงจะเปิดโหมดโต้ตอบได้'
              }
              onClick={() => sandboxOrigin && setMode('interactive')}
            >
              โต้ตอบ (Sandbox แยก Origin)
            </button>
          )}
          <button
            type="button"
            className={mode === 'code' ? 'quiet active' : 'quiet'}
            onClick={() => setMode('code')}
          >
            ดูโค้ด
          </button>
        </div>
      </div>

      {mode === 'code' ? (
        <pre className="html-sandbox-code">
          <code>{code}</code>
        </pre>
      ) : mode === 'interactive' && sandboxOrigin ? (
        <iframe
          ref={iframeRef}
          title="Interactive HTML Sandbox"
          className="html-sandbox-iframe"
          sandbox="allow-scripts allow-same-origin"
          referrerPolicy="no-referrer"
          src={`${sandboxOrigin}/html-sandbox.html?parentOrigin=${encodeURIComponent(window.location.origin)}`}
          onLoad={send}
        />
      ) : (
        <iframe
          title="Static HTML Preview"
          className="html-sandbox-iframe"
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={staticDoc}
        />
      )}
    </div>
  );
}
