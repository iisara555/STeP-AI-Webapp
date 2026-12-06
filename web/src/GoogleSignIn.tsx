// Cloud Workspace sign-in: Google's own button (Google Identity Services) gives an ID token that is exchanged once
// with the Gateway for a sliding 15-day HttpOnly session cookie. Loaded only in Cloud Workspace mode.
import { useEffect, useRef, useState } from 'react';
import { ApiError } from './host.ts';
import { exchangeGatewaySession } from './gateway.ts';

type Gis = {
  accounts: {
    id: {
      initialize(options: Record<string, unknown>): void;
      renderButton(element: HTMLElement, options: Record<string, unknown>): void;
      prompt(): void;
      disableAutoSelect(): void;
    };
  };
};
declare global {
  interface Window {
    google?: Gis;
  }
}

const SCRIPT = 'https://accounts.google.com/gsi/client';
let loading: Promise<Gis> | undefined;
function loadGis() {
  loading ??= new Promise<Gis>((resolve, reject) => {
    if (window.google?.accounts?.id) return resolve(window.google);
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () =>
      window.google ? resolve(window.google) : reject(new ApiError('GOOGLE_LOGIN_FAILED'));
    script.onerror = () => {
      loading = undefined;
      reject(new ApiError('GOOGLE_LOGIN_FAILED'));
    };
    document.head.append(script);
  });
  return loading;
}

/** Signals App that this tab now holds a session (or lost it). */
export const CREDENTIAL_EVENT = 'step-gateway-credential';

export function signOutOfGoogle() {
  window.google?.accounts.id.disableAutoSelect();
}

/** The page's own theme (it can differ from the device's when a person picks one). */
function darkScheme() {
  return getComputedStyle(document.documentElement).colorScheme.includes('dark');
}

export function GoogleSignIn({
  clientId,
  baseUrl,
  onError,
  onSignedIn,
  autoSelect = true,
}: {
  clientId: string;
  baseUrl: string;
  onError: (error: unknown) => void;
  onSignedIn?: (session: { userId: string; email: string; admin: boolean }) => void;
  autoSelect?: boolean;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const onErrorRef = useRef(onError);
  const onSignedInRef = useRef(onSignedIn);
  onErrorRef.current = onError;
  onSignedInRef.current = onSignedIn;
  useEffect(() => {
    let active = true;
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    let draw: (() => void) | undefined;
    loadGis()
      .then((google) => {
        if (!active || !slot.current) return;
        google.accounts.id.initialize({
          client_id: clientId,
          // Returning employees are signed in again without a click while their Google session lasts.
          auto_select: autoSelect,
          itp_support: true,
          callback: ({ credential }: { credential?: string }) => {
            if (!credential) {
              onErrorRef.current(new ApiError('GOOGLE_LOGIN_FAILED'));
              return;
            }
            void exchangeGatewaySession(baseUrl, credential)
              .then((session) => {
                if (!active) return;
                onSignedInRef.current?.(session);
                window.dispatchEvent(new CustomEvent(CREDENTIAL_EVENT, { detail: session.userId }));
              })
              .catch((error) => {
                if (active) onErrorRef.current(error);
              });
          },
        });
        draw = () =>
          slot.current &&
          google.accounts.id.renderButton(slot.current, {
            // Google's dark button on the dark theme, so it reads as part of the page, not a white card.
            theme: darkScheme() ? 'filled_black' : 'outline',
            size: 'large',
            shape: 'pill',
            text: 'signin_with',
            locale: 'th',
            width: Math.min(320, slot.current.parentElement?.clientWidth || 320),
          });
        draw();
        scheme.addEventListener('change', draw);
        if (autoSelect) google.accounts.id.prompt();
        setReady(true);
      })
      .catch((error) => active && onErrorRef.current(error));
    return () => {
      active = false;
      if (draw) scheme.removeEventListener('change', draw);
    };
  }, [clientId, baseUrl, autoSelect]);
  return (
    <div className="google-sign-in" aria-busy={!ready}>
      <div ref={slot} />
      {!ready && <span className="muted">กำลังเปิดปุ่มลงชื่อเข้าใช้ของ Google…</span>}
    </div>
  );
}
