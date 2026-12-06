import { createBrowserServer } from './service.ts';

const host = process.env.STEP_BROWSER_HOST || '0.0.0.0';
const port = Number(process.env.STEP_BROWSER_PORT || '8895');

const { server, close } = createBrowserServer();
server.listen(port, host, () => {
  console.log(`STeP Browser sidecar: http://${host}:${port}`);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void close().finally(() => process.exit(0));
  });
}
