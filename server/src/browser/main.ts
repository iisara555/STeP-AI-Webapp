import { browserActionToken, listenerToken } from '../sidecar-auth-config.ts';
import { createBrowserServer } from './service.ts';

const host = process.env.STEP_BROWSER_HOST || '127.0.0.1';
const port = Number(process.env.STEP_BROWSER_PORT || '8895');
const authToken = listenerToken(process.env, 'STEP_BROWSER_TOKEN', host);

const actionToken = browserActionToken(process.env);

const { server, close } = createBrowserServer({ authToken, ...(actionToken ? { actionToken } : {}) });
server.listen(port, host, () => {
  console.log(`STeP Browser sidecar: http://${host}:${port}${actionToken ? ' (task browsers on)' : ''}`);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void close().finally(() => process.exit(0));
  });
}
