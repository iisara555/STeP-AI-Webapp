// Browser performance checks of the production build (docs/performance/FRONTEND_AUDIT.md). The app is built for the
// Gateway exactly as it is deployed (Vite production build, VITE_GATEWAY_URL set) and served by `vite preview` next
// to the scripted test Gateway (server/test/support/e2e-gateway.ts): no AI provider, no Google service.
//
//   npm run test:perf            # writes test-results/perf/web-vitals.json
import { defineConfig } from '@playwright/test';

const APP_PORT = 5176;
const GATEWAY_PORT = 8798;
export const PERF_APP = `http://127.0.0.1:${APP_PORT}`;
export const PERF_GATEWAY = `http://127.0.0.1:${GATEWAY_PORT}`;

export default defineConfig({
  testDir: '.',
  testMatch: /web-vitals\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  reporter: [['list']],
  use: {
    baseURL: PERF_APP,
    trace: 'off',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      args: ['--no-sandbox'],
    },
  },
  webServer: [
    {
      command: 'npx tsx server/test/support/e2e-gateway.ts',
      cwd: '../..',
      url: `${PERF_GATEWAY}/healthz`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { STEP_E2E_GATEWAY_PORT: String(GATEWAY_PORT), STEP_E2E_ORIGIN: PERF_APP },
    },
    {
      command: `npx vite build web --outDir dist-perf --emptyOutDir && npx vite preview web --outDir dist-perf --host 127.0.0.1 --port ${APP_PORT} --strictPort`,
      cwd: '../..',
      url: PERF_APP,
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        VITE_SUPABASE_URL: '',
        VITE_SUPABASE_PUBLISHABLE_KEY: '',
        VITE_GATEWAY_URL: PERF_GATEWAY,
        VITE_GOOGLE_CLIENT_ID: 'synthetic-client.apps.googleusercontent.com',
      },
    },
  ],
  projects: [
    { name: 'desktop', use: { browserName: 'chromium', viewport: { width: 1440, height: 900 } } },
    {
      // A mid-range phone: 4x slower CPU and a 4G-like connection are applied in the spec through CDP.
      name: 'mobile',
      use: { browserName: 'chromium', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    },
  ],
});
