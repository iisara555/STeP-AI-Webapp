import { test, expect, type Page } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const SHOT_DIR = process.env.STEP_CAPTURE_DIR;

function credential(subject = 'e2e-employee', email = 'e2e@step.example') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email, exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

async function signInCloud(page: Page, subject?: string, email?: string) {
  const res = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject, email) },
  });
  expect(res.ok()).toBe(true);
}

/** Opens the app as a phone with a synthetic microphone: MediaRecorder gives a small piece every second. */
async function openWithMicrophone(page: Page) {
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
        const timer = setInterval(() => {
          if (this.state === 'inactive') clearInterval(timer);
          else if (this.state === 'recording')
            this.ondataavailable?.({ data: new Blob(['synthetic'], { type: 'audio/webm' }) });
        }, 1000);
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
}

async function openRecorder(page: Page) {
  await page.getByRole('button', { name: /AI Note/ }).click();
  await page.getByRole('button', { name: /อัดเสียง/ }).click({ timeout: 10_000 });
}

test('two fast Start taps leave no live recorder after Stop', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile-only recorder sheet');
  await openWithMicrophone(page);
  await openRecorder(page);
  await page.evaluate(() => {
    const recorders: MediaRecorder[] = [];
    Object.assign(window, { recorders });
    const Base = window.MediaRecorder;
    window.MediaRecorder = class extends Base {
      constructor(stream: MediaStream, options?: MediaRecorderOptions) {
        super(stream, options);
        recorders.push(this);
      }
    };
  });
  await page.getByRole('button', { name: 'เริ่มอัดเสียง' }).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await page.getByRole('button', { name: 'หยุดและถอดเสียง' }).click();
  const states = await page.evaluate(() =>
    (window as unknown as { recorders: MediaRecorder[] }).recorders.map((r) => r.state),
  );
  expect(states).toEqual(['inactive']);
});

test('mobile voice note shows wake lock status and minimizes into a live floating pill over Chat', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile-only recorder sheet');
  await openWithMicrophone(page);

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

test('a minimized recording goes on while another page is open', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile-only recorder sheet');
  await openWithMicrophone(page);
  await openRecorder(page);
  await page.getByRole('button', { name: 'เริ่มอัดเสียง' }).click();
  await page.getByRole('button', { name: /ย่อไปใช้แชตต่อ/ }).click();
  const miniBar = page.locator('.note-mini-bar');
  await expect(miniBar).toBeVisible();

  await page.getByRole('button', { name: 'ผู้ช่วยเบิกจ่าย' }).click();
  await expect(page).toHaveURL(/\/receipt/);
  const seconds = async () => Number((await miniBar.innerText()).match(/:(\d\d)/)?.[1]);
  const before = await seconds();
  await expect.poll(seconds, { timeout: 10_000 }).toBeGreaterThan(before + 1);
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/mobile-voice-minibar-receipt.png` });

  await miniBar.getByRole('button', { name: 'เปิดกลับ' }).click();
  await expect(page.getByRole('button', { name: 'หยุดและถอดเสียง' })).toBeVisible();
});

test('an unfinished recording is offered only to the account that made it, and not replaced without asking', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile-only recorder sheet');
  await openWithMicrophone(page);
  await openRecorder(page);
  await page.getByRole('button', { name: 'เริ่มอัดเสียง' }).click();
  await expect(page.getByText('กำลังบันทึกเสียง')).toBeVisible();
  await page.waitForTimeout(4500); // One saved copy every 3 seconds.
  page.on('dialog', (dialog) => void (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()));

  const recovery = page.getByRole('region', { name: 'กู้คืนเสียงที่อัดค้างไว้' });
  await page.context().clearCookies();
  await signInCloud(page, 'e2e-admin', 'admin@step.example');
  await page.goto(`${APP}/`, { waitUntil: 'networkidle' });
  await openRecorder(page);
  await expect(page.getByRole('button', { name: 'เริ่มอัดเสียง' })).toBeEnabled();
  await page.waitForTimeout(500);
  await expect(recovery).toHaveCount(0);

  await page.context().clearCookies();
  await signInCloud(page);
  await page.goto(`${APP}/`, { waitUntil: 'networkidle' });
  await openRecorder(page);
  await expect(recovery).toBeVisible();

  // Refusing the question keeps the old recording and starts nothing.
  await page.getByRole('button', { name: 'เริ่มอัดเสียง' }).click();
  const asked = page.getByRole('alertdialog');
  await expect(asked).toContainText('ทิ้งเสียงที่อัดค้างไว้');
  await asked.getByRole('button', { name: 'ยกเลิก' }).click();
  await expect(recovery).toBeVisible();
  await expect(page.getByText('กำลังบันทึกเสียง')).toHaveCount(0);
});
