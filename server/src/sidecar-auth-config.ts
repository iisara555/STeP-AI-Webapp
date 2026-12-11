// Production entrypoints must never start an unauthenticated browser/search service.
type Env = Record<string, string | undefined>;
type TokenName = 'STEP_BROWSER_TOKEN' | 'STEP_WEB_SEARCH_TOKEN';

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
