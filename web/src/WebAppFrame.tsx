// A web page the AI made, running in its closed frame (server/src/gateway/web-apps.ts). The Gateway gives the page
// an opaque origin of its own, so it never reaches this app's sign-in, data or network; the frame here adds the
// same sandbox, and listens only for the page's error messages so the employee can ask the AI to fix them.
import { useEffect, useRef, useState } from 'react';

export function WebAppFrame({
  name,
  url,
  reload,
  onError,
}: {
  name: string;
  url: string;
  /** Changing it starts the page again from the beginning. */
  reload: number;
  onError: (message: string) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setLoaded(false);
  }, [url, reload]);
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      // Only this frame's page, whose origin is opaque ("null"); its text is shown, never run.
      if (event.source !== frame.current?.contentWindow || event.origin !== 'null') return;
      const data = event.data as { type?: unknown; message?: unknown } | null;
      if (data?.type === 'step-app-error' && typeof data.message === 'string' && data.message.trim())
        onError(data.message.trim().slice(0, 300));
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [onError]);
  return (
    <iframe
      key={reload}
      ref={frame}
      className={'web-app-frame' + (loaded ? ' loaded' : '')}
      title={name}
      src={url}
      sandbox="allow-scripts allow-pointer-lock allow-downloads"
      allow="fullscreen 'none'; camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'"
      referrerPolicy="no-referrer"
      loading="lazy"
      onLoad={() => setLoaded(true)}
    />
  );
}
