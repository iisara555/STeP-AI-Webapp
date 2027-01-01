// Production entrypoints must never start an unauthenticated browser/search service.
type Env = Record<string, string | undefined>;
type TokenName =
  'STEP_BROWSER_TOKEN' | 'STEP_BROWSER_ACTION_TOKEN' | 'STEP_WEB_SEARCH_TOKEN' | 'STEP_OCR_TOKEN';

export function requiresSidecarAuth(env: Env): boolean {
  return env.NODE_ENV === 'production' || env.STEP_REQUIRE_SIDECAR_AUTH === '1';
}

export function sidecarToken(env: Env, name: TokenName, required: boolean): string | undefined {
  const token = env[name]?.trim() || undefined;
  if (required && (!token || !/^[\x21-\x7e]{32,512}$/.test(token))) {
    // Never include the credential in an error or log.
    throw new Error(name + '_REQUIRED');
  }
  return token;
}

export function listenerToken(env: Env, name: TokenName, host: string): string | undefined {
  const loopback = host === '127.0.0.1' || host === '::1';
  return sidecarToken(env, name, requiresSidecarAuth(env) || !loopback);
}

export function gatewaySidecarTokens(env: Env) {
  const strict = requiresSidecarAuth(env);
  return {
    browserToken: sidecarToken(env, 'STEP_BROWSER_TOKEN', strict && Boolean(env.STEP_BROWSER_URL?.trim())),
    webSearchToken: sidecarToken(
      env,
      'STEP_WEB_SEARCH_TOKEN',
      strict && Boolean(env.STEP_WEB_SEARCH_URL?.trim()),
    ),
  };
}

/**
 * The shared token between the Gateway and the Thai OCR sidecar (deploy/thai-ocr/step_ocr_auth.py). Required in
 * production whenever STEP_OCR_URL is set; optional elsewhere, but a token that is set must be strong. The Gateway is
 * the OCR's only caller: runtimes never receive this token, and with an isolated runtime network cannot reach the OCR.
 */
export function ocrToken(env: Env): string | undefined {
  const token = sidecarToken(
    env,
    'STEP_OCR_TOKEN',
    requiresSidecarAuth(env) && Boolean(env.STEP_OCR_URL?.trim()),
  );
  if (token && !/^[\x21-\x7e]{32,512}$/.test(token)) throw new Error('STEP_OCR_TOKEN_INVALID');
  return token;
}

/** Adds the OCR bearer token to a request's headers (unchanged without one). */
export function withOcrAuth(
  headers: Record<string, string>,
  token: string | undefined,
): Record<string, string> {
  return token ? { ...headers, Authorization: `Bearer ${token}` } : headers;
}

/**
 * The token for task browsers (clicking, filling, an employee taking over). Optional: unset means the sidecar only
 * reads pages, as before. When set it must be a strong token different from the render token, because Workspace
 * runtimes hold the render token and must never act on a page without the Gateway's approval.
 */
export function browserActionToken(env: Env): string | undefined {
  const token = sidecarToken(env, 'STEP_BROWSER_ACTION_TOKEN', false);
  if (!token) return undefined;
  if (!/^[\x21-\x7e]{32,512}$/.test(token) || token === env.STEP_BROWSER_TOKEN?.trim())
    throw new Error('STEP_BROWSER_ACTION_TOKEN_INVALID');
  return token;
}
