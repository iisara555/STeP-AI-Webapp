// Cloud Workspace sign-in: Google's own button (Google Identity Services) gives an ID token that is exchanged once
// with the Gateway for a sliding 15-day HttpOnly session cookie. Loaded only in Cloud Workspace mode.
import { useEffect, useRef, useState } from 'react';
import { ApiError } from './host.ts';
import { credentialClaims, exchangeGatewaySession, gatewayConfig } from './gateway.ts';
import { inAppBrowser, lineExternalUrl, outsideDomain, withoutLineFlag } from './sign-in-account.ts';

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
  domain = gatewayConfig()?.domain,
}: {
  clientId: string;
  baseUrl: string;
  onError: (error: unknown) => void;
  onSignedIn?: (session: { userId: string; email: string; admin: boolean }) => void;
  autoSelect?: boolean;
  domain?: string;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [app] = useState(() => inAppBrowser(navigator.userAgent));
  /** The personal account Google returned, shown until the person picks another. */
  const [refused, setRefused] = useState('');
  const onErrorRef = useRef(onError);
  const onSignedInRef = useRef(onSignedIn);
  onErrorRef.current = onError;
  onSignedInRef.current = onSignedIn;
  useEffect(() => {
    if (app === 'line') {
      // LINE opens the page in the phone's own browser when asked; if it did not, the notice below stays.
      const outside = lineExternalUrl(window.location.href);
      if (outside) window.location.replace(outside);
      return;
    }
    if (app) return;
    const clean = withoutLineFlag(window.location.href);
    if (clean) window.history.replaceState(window.history.state, '', clean);
    let active = true;
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    let draw: (() => void) | undefined;
    loadGis()
      .then((google) => {
        if (!active || !slot.current) return;
        google.accounts.id.initialize({
          client_id: clientId,
          // Google lists only the organization's accounts; a personal Gmail on the phone stays out of the way.
          ...(domain ? { hd: domain } : {}),
          // Returning employees are signed in again without a click while their Google session lasts.
          auto_select: autoSelect,
          itp_support: true,
          callback: ({ credential }: { credential?: string }) => {
            if (!credential) {
              onErrorRef.current(new ApiError('GOOGLE_LOGIN_FAILED'));
              return;
            }
            const email = credentialClaims(credential)?.email ?? '';
            if (outsideDomain(email, domain)) {
              // Never picked again by itself: the next open shows the button, not the same refusal.
              google.accounts.id.disableAutoSelect();
              setRefused(email);
              return;
            }
            setRefused('');
            void exchangeGatewaySession(baseUrl, credential)
              .then((session) => {
                if (!active) return;
                onSignedInRef.current?.(session);
                window.dispatchEvent(new CustomEvent(CREDENTIAL_EVENT, { detail: session.userId }));
              })
              .catch((error) => {
                if (error instanceof ApiError && error.code === 'GOOGLE_LOGIN_FAILED')
                  google.accounts.id.disableAutoSelect();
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
  }, [clientId, baseUrl, autoSelect, domain, app]);
  if (app) return <OpenOutsideApp />;
  return (
    <div className="google-sign-in" aria-busy={!ready}>
      <div ref={slot} />
      {!ready && <span className="muted">กำลังเปิดปุ่มลงชื่อเข้าใช้ของ Google…</span>}
      {refused && (
        <p className="sign-in-refused" role="alert">
          <strong>{refused}</strong> ไม่ใช่บัญชี @{domain}
          <br />
          กดปุ่มด้านบน แล้วเลือก “ใช้บัญชีอื่น”
        </p>
      )}
    </div>
  );
}

/** Google refuses sign-in in apps' own browsers, so the page asks for the phone's browser instead of failing there. */
function OpenOutsideApp() {
  const [copied, setCopied] = useState(false);
  const link = withoutLineFlag(window.location.href) ?? window.location.href;
  return (
    <div className="google-sign-in sign-in-outside" role="status">
      <p>
        เปิดลิงก์นี้ใน Chrome หรือ Safari
        <br />
        <span className="muted">Google ไม่ให้ลงชื่อเข้าใช้ในเบราว์เซอร์ของแอปแชท</span>
      </p>
      <button
        type="button"
        className="primary"
        onClick={() =>
          void navigator.clipboard
            ?.writeText(link)
            .then(() => setCopied(true))
            .catch(() => setCopied(false))
        }
      >
        {copied ? 'คัดลอกแล้ว' : 'คัดลอกลิงก์'}
      </button>
    </div>
  );
}
