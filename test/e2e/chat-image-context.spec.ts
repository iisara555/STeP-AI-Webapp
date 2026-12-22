import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };
const IMAGE_NAME = 'messageImage_1234567890123 (2).png';
const REFERENCE = /^workspace-file-(?:h[a-f0-9]{8}-){3}h[a-f0-9]{8}\.png$/;

async function sourceImage(page: Page) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 100;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 160, 100);
    ctx.fillStyle = '#000';
    ctx.fillText('SYNTHETIC SOURCE', 12, 50);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  return Buffer.from(data, 'base64');
}

async function signIn(page: Page) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credential = `${part({ alg: 'RS256' })}.${part({ sub: 'e2e-employee', email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  expect(
    (await page.request.post(GATEWAY + '/api/auth/session', { headers, data: { credential } })).ok(),
  ).toBe(true);
  await page.goto(APP);
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible();
}

async function reopen(page: Page, title: string, isMobile: boolean) {
  await page.reload();
  if (isMobile) await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).click();
  await page
    .getByRole('button', { name: new RegExp('^' + title) })
    .first()
    .click();
}

test('Word waits for the source image and embeds its bytes when opening the staged draft', async ({
  page,
}, info) => {
  await signIn(page);
  const uploaded = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/files'),
  );
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'แนบไฟล์', exact: true }).click();
  await (
    await chooser
  ).setFiles({ name: 'proof_1234567890123.png', mimeType: 'image/png', buffer: await sourceImage(page) });
  const stored = await (await uploaded).json();
  const send = async (message: string) => {
    await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill(message);
    await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  };
  await send('ต้นเรื่องรูปภาพทดสอบ Word ' + info.project.name);
  await expect(page.locator('.message.assistant')).toHaveCount(1, { timeout: 15000 });
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 15000 });
  await send(
    'ช่วยร่างรายงานผลกิจกรรม __E2E_FORMAT__\nรายงานผลกิจกรรมสังเคราะห์\n\nBeforeImage ![Source](step-file://' +
      stored.reference +
      ') AfterImage',
  );
  await expect(page.getByRole('region', { name: 'ร่างเอกสาร', exact: true })).toBeVisible({ timeout: 15000 });
  let release!: () => void;
  const delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/draft/images', async (route) => {
    await delay;
    await route.fulfill({ status: 400, json: { code: 'DOCUMENT_IMAGE_INVALID' } });
  });
  const request = page.waitForRequest((r) => r.url().endsWith('/draft/images'), { timeout: 10000 });
  await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).click();
  const pane = page.getByRole('complementary', { name: 'ผลงาน' });
  const button = pane.getByRole('button', { name: 'ส่งออก', exact: true });
  try {
    await request;
    await expect(button).toBeDisabled();
    await expect(pane.getByRole('button', { name: 'บันทึก', exact: true })).toBeDisabled();
  } finally {
    release();
  }
  await expect(pane.getByRole('alert')).toContainText('ยังแนบรูปภาพในร่างไม่สำเร็จ');
  await expect(button).toBeDisabled();
  await page.unroute('**/draft/images');
  await pane.getByRole('button', { name: 'ลองอีกครั้ง', exact: true }).click();
  await expect(button).toBeEnabled();
  const download = page.waitForEvent('download');
  await button.click();
  const file = await download;
  await file.saveAs(info.outputPath('source-image.docx'));
  const zip = await JSZip.loadAsync(await readFile((await file.path())!));
  const xml = await zip.file('word/document.xml')!.async('string');
  expect(xml).toMatch(/BeforeImage[\s\S]*<w:drawing>[\s\S]*AfterImage/);
  expect(xml).not.toMatch(/step-file:|step-asset:|workspace-file-/);
  const media = zip.file(/^word\/media\/.+\.png$/);
  expect(media).toHaveLength(1);
  const png = await media[0].async('nodebuffer');
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([160, 100]);
});

test('an uploaded source image previews in chat and keeps its safe reference over a follow-up and reload', async ({
  page,
  isMobile,
}, info) => {
  await signIn(page);
  const uploaded = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/files'),
  );
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'แนบไฟล์', exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name: IMAGE_NAME,
    mimeType: 'image/png',
    buffer: await sourceImage(page),
  });
  const stored = await (await uploaded).json();
  expect(stored.reference).toMatch(REFERENCE);
  const title = `ต้นเรื่องภาพใหม่ ${info.project.name}`;
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill(title);
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/runs'));
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  const first = (await sent).postDataJSON();
  expect(first.text).toContain(stored.reference);
  expect(first.text).not.toContain('1234567890123');
  expect(first.images).toHaveLength(1);
  const image = page.locator('.message.user .workspace-image-card img');
  await expect(image).toBeVisible({ timeout: 15000 });
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'ขยายภาพ ภาพที่แนบ', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'ภาพที่แนบ', exact: true });
  await expect(modal.locator('img')).toBeVisible();
  await modal.getByRole('button', { name: 'ปิด', exact: true }).click();
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 15000 });
  const next = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/runs'));
  await page
    .getByRole('textbox', { name: 'ข้อความถึง AI' })
    .fill('rewrite อีกรอบให้ถูก format โดยใช้ภาพต้นเรื่องเดิม');
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  expect((await next).postDataJSON().sessionId).toBe(first.sessionId);
  await expect(page.locator('.message.assistant')).toHaveCount(2, { timeout: 15000 });
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 15000 });
  await reopen(page, title, isMobile);
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator('.message.user').last()).toContainText('rewrite อีกรอบ');
});

test('a historical masked attachment name resolves its stored image after reload', async ({
  page,
  isMobile,
}, info) => {
  await signIn(page);
  const home = (await (await page.request.get(GATEWAY + '/api/workspaces')).json()).find(
    (w: { name: string }) => w.name === 'งานของฉัน',
  );
  const root = `${GATEWAY}/api/workspaces/${home.id}`;
  const uploaded = await page.request.post(root + '/files?name=' + encodeURIComponent(IMAGE_NAME), {
    headers: { ...headers, 'Content-Type': 'application/octet-stream' },
    data: await sourceImage(page),
  });
  expect(uploaded.ok()).toBe(true);
  const stored = await uploaded.json();
  const title = `ต้นเรื่องภาพเก่า ${info.project.name}`;
  const body = title + '\n\nไฟล์แนบ: ' + stored.name.replace('1234567890123', '[หมายเลขบัตรถูกปิดบัง]');
  const started = await page.request.post(root + '/runs', { headers, data: { text: body } });
  expect(started.ok()).toBe(true);
  const run = await started.json();
  await expect
    .poll(async () => (await (await page.request.get(root + '/runs/' + run.id)).json()).status, {
      timeout: 15000,
    })
    .toBe('done');
  await reopen(page, title, isMobile);
  const image = page.locator('.message.user .workspace-image-card img');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await page.locator('.message.user .workspace-image-trigger').click();
  await expect(page.getByRole('dialog').locator('img')).toBeVisible();
});

test('attached files show at once with progress, can be cancelled, and are not fetched again after sending', async ({
  page,
}, info) => {
  await signIn(page);
  // A detailed 4032x3024 photo, as a phone takes.
  const photo = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 4032;
      canvas.height = 3024;
      const ctx = canvas.getContext('2d')!;
      for (let i = 0; i < 60000; i++) {
        ctx.fillStyle = `hsl(${(i * 47) % 360} 60% ${30 + (i % 50)}%)`;
        ctx.fillRect((i * 7919) % 4032, (i * 104729) % 3024, 24, 24);
      }
      return canvas.toDataURL('image/jpeg', 0.95).split(',')[1];
    }),
    'base64',
  );
  expect(photo.length).toBeGreaterThan(1_000_000);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const sizes: Record<string, number> = {};
  await page.route('**/files?name=*', async (route) => {
    const name = new URL(route.request().url()).searchParams.get('name')!;
    sizes[name] = route.request().postDataBuffer()?.length ?? 0;
    await held;
    await route.continue().catch(() => {});
  });
  let downloads = 0;
  page.on('request', (r) => {
    if (r.method() === 'GET' && /\/files\/[^/]+$/.test(new URL(r.url()).pathname)) downloads++;
  });
  const photoName = `photo-${info.project.name}.jpg`;
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'แนบไฟล์', exact: true }).click();
  await (
    await chooser
  ).setFiles([
    { name: photoName, mimeType: 'image/jpeg', buffer: photo },
    { name: 'wrong.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 synthetic') },
  ]);
  const files = page.locator('.composer-files');
  await expect(files.getByRole('progressbar')).toHaveCount(2);
  await expect(files.locator('img.composer-file-thumb')).toBeVisible();
  if (process.env.STEP_AUDIT_SHOT_DIR)
    await page.screenshot({ path: `${process.env.STEP_AUDIT_SHOT_DIR}/sending-${info.project.name}.png` });
  await page.getByRole('button', { name: 'ยกเลิกการส่ง wrong.pdf' }).click();
  await expect(files).not.toContainText('wrong.pdf');
  await expect.poll(() => sizes[photoName] ?? 0).toBeGreaterThan(0);
  expect(sizes[photoName]).toBeLessThan(photo.length * 0.8);
  release();
  await expect(files.getByRole('progressbar')).toHaveCount(0);
  await expect(files.locator('img.composer-file-thumb')).toHaveCount(1);
  let start!: () => void;
  const starting = new Promise<void>((resolve) => (start = resolve));
  await page.route('**/runs', async (route) => {
    if (route.request().method() === 'POST') await starting;
    await route.continue();
  });
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await composer.fill('ภาพใหญ่ ' + info.project.name);
  const sending = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/runs'));
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  await sending;
  await expect(composer).toHaveValue('');
  start();
  const image = page.locator('.message.user .workspace-image-card img');
  await expect(image).toBeVisible({ timeout: 15000 });
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(2048);
  expect(downloads).toBe(0);
  if (process.env.STEP_AUDIT_SHOT_DIR)
    await page.screenshot({ path: `${process.env.STEP_AUDIT_SHOT_DIR}/sent-${info.project.name}.png` });
});
