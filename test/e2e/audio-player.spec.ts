import { expect, test } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };
const SHOT_DIR = process.env.STEP_AUDIT_SHOT_DIR;

/** Two seconds of a quiet synthetic tone as a WAV file, made here so no recording is kept in the repository. */
function tone(seconds = 2, rate = 8000) {
  const samples = seconds * rate;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++)
    wav.writeInt16LE(Math.round(2000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  return wav;
}

// Chrome's own audio controls draw over themselves and miss clicks under the page zoom of ขยาย/ย่อ, so the web plays
// speech with its own button; this checks it plays, seeks and shows the time with the page at 90 %.
test('speech plays from the app’s own player with the page zoomed out', async ({ page }, info) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const sub = `e2e-research-audio-${info.project.name}-${Date.now()}`;
  const credential = `${part({ alg: 'RS256' })}.${part({ sub, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  expect(
    (await page.request.post(GATEWAY + '/api/auth/session', { headers, data: { credential } })).ok(),
  ).toBe(true);
  await page.goto(APP);
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible();
  const ws = 'ws_' + 'a'.repeat(32);
  await page.route('**/api/artifacts', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            kind: 'file',
            workspaceId: ws,
            name: 'speech-0a1b2c.mp3',
            bytes: 32_044,
            mime: 'audio/mpeg',
            madeAt: new Date().toISOString(),
          },
        ],
      },
    }),
  );
  await page.route(/\/files\/speech-0a1b2c\.mp3$/, (route) =>
    route.fulfill({ body: tone(), contentType: 'audio/wav' }),
  );
  await page.evaluate(() => localStorage.setItem('step.zoom', '0.9'));
  await page.goto(APP + '/artifacts');
  await page.getByRole('button', { name: 'ดู speech-0a1b2c.mp3' }).click();

  const player = page.getByRole('group', { name: 'speech-0a1b2c.mp3' });
  await expect(player).toContainText('0:00 / 0:02');
  await expect(page.locator('audio[controls]')).toHaveCount(0);
  await player.getByRole('button', { name: 'เล่นเสียง' }).click();
  await expect(player.getByRole('button', { name: 'หยุดเสียง' })).toBeVisible();
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/audio-player-${info.project.name}.png` });
  await expect
    .poll(() => page.locator('.audio-player audio').evaluate((a: HTMLAudioElement) => a.currentTime))
    .toBeGreaterThan(0);
  // Played to the end, the button offers play again and starts from the beginning.
  await expect(player.getByRole('button', { name: 'เล่นเสียง' })).toBeVisible({ timeout: 5_000 });
  await player.getByRole('slider', { name: 'ตำแหน่งเสียง' }).fill('1');
  await expect(player).toContainText('0:01 / 0:02');
});
