import { test, expect, type Page } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const SHOT_DIR = process.env.STEP_CAPTURE_DIR;

function credential(subject = 'e2e-employee') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

async function signInCloud(page: Page) {
  const res = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential() },
  });
  expect(res.ok()).toBe(true);
}

test('mobile voice note shows wake lock status and minimizes into a live floating pill over Chat', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile-only recorder sheet');
  await page.addInitScript(() => {
    localStorage.setItem('step-theme', 'light');
    // Synthetic Wake Lock + MediaRecorder stub (no real mic hardware needed in CI).
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        async request() {
          return {
            released: false,
            async release() {
              this.released = true;
            },
            addEventListener() {},
          };
        },
      },
    });
    const fakeTrack = { stop() {}, addEventListener() {}, readyState: 'live' };
    const fakeStream = { getTracks: () => [fakeTrack], getAudioTracks: () => [fakeTrack] };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => fakeStream },
    });
    class FakeMediaRecorder {
      static isTypeSupported() {
        return true;
      }
      state = 'inactive';
      mimeType = 'audio/webm';
      stream = fakeStream;
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start() {
        this.state = 'recording';
        setTimeout(
          () => this.ondataavailable?.({ data: new Blob(['synthetic'], { type: 'audio/webm' }) }),
          200,
        );
      }
      pause() {
        this.state = 'paused';
      }
      resume() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    (window as unknown as { MediaRecorder: typeof FakeMediaRecorder }).MediaRecorder = FakeMediaRecorder;
  });
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  await signInCloud(page);
  await page.goto(`${APP}/`, { waitUntil: 'networkidle' });

  await page.getByRole('button', { name: /AI Note/ }).click();
  await expect(page.getByRole('button', { name: /อัดเสียง/ })).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: /อัดเสียง/ }).click();

  await page.getByRole('button', { name: 'เริ่มอัดเสียง' }).click();
  await expect(page.getByText('กำลังบันทึกเสียง')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/กันจอดับเปิดอยู่/)).toBeVisible();

  if (SHOT_DIR) {
    await page.screenshot({ path: `${SHOT_DIR}/mobile-voice-recording.png`, fullPage: false });
  }

  // Minimize to use Chat while recording continues live.
  await page.getByRole('button', { name: /ย่อไปใช้แชตต่อ/ }).click();
  const miniBar = page.locator('.note-mini-bar');
  await expect(miniBar).toBeVisible({ timeout: 5_000 });
  await expect(miniBar).toContainText('กำลังบันทึกเสียง');

  if (SHOT_DIR) {
    await page.screenshot({ path: `${SHOT_DIR}/mobile-voice-minibar.png`, fullPage: false });
  }

  // Reopen the full recorder sheet cleanly.
  await miniBar.getByRole('button', { name: 'เปิดกลับ' }).click();
  await expect(page.getByRole('button', { name: 'หยุดและถอดเสียง' })).toBeVisible();
});
