import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
// Tools live under "เครื่องมือ" in the sidebar, as on Desktop. A tool's name may carry a status badge (ทดลอง).
async function menu(page: Page, name: string) {
  const open = page.getByRole('button', { name: 'เปิดเมนู', exact: true });
  if (await open.isVisible()) await open.click();
  await page
    .getByRole('navigation', { name: 'เครื่องมือ' })
    .getByRole('button', { name: new RegExp('^' + name) })
    .click();
}
async function theme(page: Page, label: 'สว่าง' | 'มืด' | 'ตามระบบ') {
  await page.getByRole('button', { name: 'เมนู STeP', exact: true }).click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
}
test('document form creates an editable private draft and waits for AI consent', async ({ page }) => {
  const external: string[] = [];
  page.on('request', (r) => {
    if (!new URL(r.url()).hostname.match(/^(127\.0\.0\.1|localhost)$/)) external.push(r.url());
  });
  await page.goto('/?demo=1');
  await menu(page, 'เครื่องมือร่างเอกสาร');
  await page.getByRole('button', { name: 'ร่างบันทึกข้อความ', exact: true }).click();
  await page.getByRole('textbox', { name: 'เรื่อง', exact: true }).fill('โครงการสังเคราะห์');
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toHaveValue(/USER_INPUT/);
  const draft = page.getByRole('textbox', { name: 'ร่างเอกสาร', exact: true });
  await expect(draft).toContainText('โครงการสังเคราะห์');
  await expect(page.getByRole('button', { name: 'เปิดในผลงาน' })).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Markdown', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'ร่าง Markdown' })
    .fill(
      '# บันทึกข้อความ\n\nเรื่อง ทดสอบ\n\n## หัวเรื่อง\n\n- ข้อแรก\n\n| รายการ | จำนวน |\n| --- | --- |\n| ทดสอบ | 2 |',
    );
  // A memo starts on the สารบรรณ page with "- ๒ -" page numbers from page 2 and the 1.5 cm Garuda, as on Desktop.
  await page.getByRole('button', { name: 'ตั้งค่าส่งออก', exact: true }).click();
  await expect(page.getByLabel('การจัดหน้า', { exact: true })).toHaveValue('saraban');
  await expect(page.getByLabel('รูปแบบเลขหน้า', { exact: true })).toHaveValue('saraban');
  await expect(page.getByLabel('ตำแหน่งเลขหน้า', { exact: true })).toBeDisabled();
  await expect(page.getByLabel('ตราครุฑ', { exact: true })).toHaveValue('auto');
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'ส่งออก', exact: true }).click();
  const zip = await JSZip.loadAsync(await readFile((await (await downloaded).path())!));
  const xml = (await zip.file('word/document.xml')!.async('string')).replace(/​/g, '');
  // Page 1 has its own header with the Garuda; later pages carry the page number.
  const headers = await Promise.all(
    Object.keys(zip.files)
      .filter((n) => /^word\/header\d+\.xml$/.test(n))
      .map(async (n) => (await zip.file(n)!.async('string')).replace(/​/g, '')),
  );
  const header = headers.find((h) => h.includes('<w:drawing>')) || '';
  expect(headers.some((h) => h.includes('PAGE'))).toBe(true);
  expect(header).toContain('บันทึกข้อความ');
  expect(header).toContain('cx="540000"');
  expect(xml).toContain('หัวเรื่อง');
  expect(xml).toContain('<w:tbl>');
  expect(xml).toContain('Heading2');
  expect(xml).toContain('w:left="1701"');
  // The pinned TH Sarabun New faces are embedded, so the file opens the same on a computer without them.
  expect(Object.keys(zip.files).filter((n) => /^word\/fonts\/.+\.odttf$/.test(n))).toHaveLength(4);
  expect(await zip.file('word/settings.xml')!.async('string')).toContain('w:embedTrueTypeFonts w:val="1"');
  await expect(page.getByRole('status').getByText('ฝังฟอนต์ครบแล้ว', { exact: false })).toBeVisible();
  await expect(page.getByText('ตราครุฑสูง 1.5 ซม. (เฉพาะหน้าแรก)')).toBeVisible();
  await page.getByRole('tab', { name: 'หน้ากระดาษ', exact: true }).click();
  const sheet = page.frameLocator('iframe[title="ตัวอย่างหน้ากระดาษ"]');
  await expect(sheet.getByRole('img', { name: 'ตราครุฑ' })).toBeVisible();
  await expect(sheet.getByText('ทดสอบ', { exact: true }).first()).toBeVisible();
  await page.getByLabel('ตราครุฑ', { exact: true }).selectOption('none');
  await expect(sheet.getByRole('img', { name: 'ตราครุฑ' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'แก้ไข', exact: true }).click();
  // PDF goes through the browser's print dialog with the same A4 page; headless Chromium prints without a dialog.
  await page.getByLabel('รูปแบบไฟล์', { exact: true }).selectOption('pdf');
  await page.getByRole('button', { name: 'ส่งออก', exact: true }).click();
  await expect(page.getByText('เลือก “บันทึกเป็น PDF” ในหน้าพิมพ์', { exact: false })).toBeVisible();
  await expect(page.getByText('ไม่ใส่ตราครุฑ', { exact: true }).last()).toBeVisible();
  for (const mode of ['มืด', 'สว่าง'] as const) {
    await theme(page, mode);
    expect(
      (await new AxeBuilder({ page }).include('.artifact-pane').withTags(['wcag2a', 'wcag2aa']).analyze())
        .violations,
    ).toEqual([]);
  }
  await page.getByRole('button', { name: 'ปิดร่าง', exact: true }).click();
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  await expect(
    page.getByRole('dialog').getByRole('heading', { name: 'ข้อมูลที่จะให้ AI อ่าน' }),
  ).toBeVisible();
  expect(external).toEqual([]);
});
test('rich tools keep document structure through saving, history and A4 export', async ({ page }) => {
  await page.goto('/?demo=1');
  await menu(page, 'เครื่องมือร่างเอกสาร');
  await page.getByRole('textbox', { name: 'ชื่อเอกสาร / ชื่อโครงการ', exact: true }).fill('เอกสารทดสอบ');
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();

  const pane = page.getByRole('complementary', { name: 'ผลงาน' });
  const field = pane.getByRole('textbox', { name: 'ร่างเอกสาร', exact: true });
  await field.fill('หัวเรื่องสังเคราะห์');
  await pane.getByLabel('รูปแบบข้อความ').selectOption('title');
  await expect(field.locator('h1[data-document-title]')).toHaveText('หัวเรื่องสังเคราะห์');

  await field.press('Control+a');
  await pane.getByRole('button', { name: 'ตัวหนา', exact: true }).click();
  await expect(field.locator('h1 strong')).toHaveText('หัวเรื่องสังเคราะห์');
  await field.press('End');
  await field.press('Enter');
  await pane.getByRole('button', { name: 'แทรกตาราง', exact: true }).click();
  await expect(field.locator('table tr')).toHaveCount(3);
  await pane.getByRole('combobox', { name: 'จัดการตาราง' }).selectOption('row');
  await expect(field.locator('table tr')).toHaveCount(4);
  await pane.getByRole('button', { name: 'เลิกทำ', exact: true }).click();
  await expect(field.locator('table tr')).toHaveCount(3);
  await pane.getByRole('button', { name: 'ทำซ้ำ', exact: true }).click();
  await expect(field.locator('table tr')).toHaveCount(4);
  await field.locator('h1').click();
  await field.press('End');
  await field.press('Enter');
  await pane.locator('input[type="file"]').setInputFiles({
    name: 'synthetic.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4f5wTAASYAdCX+d6sAAAAAElFTkSuQmCC',
      'base64',
    ),
  });
  await expect(field.locator('.document-image img')).toHaveAttribute('src', /^data:image\/png/);
  await pane.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(pane.getByText(/เวอร์ชัน \d+ · บันทึกแล้ว/)).toBeVisible();
  await pane.getByRole('button', { name: 'ปิดร่าง', exact: true }).click();
  await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).click();
  await expect(field.locator('h1 strong')).toHaveText('หัวเรื่องสังเคราะห์');
  await expect(field.locator('table tr')).toHaveCount(4);
  await expect(field.locator('.document-image img')).toHaveAttribute('src', /^data:image\/png/);

  await pane.getByRole('button', { name: 'ประวัติเวอร์ชัน' }).click();
  await pane.getByRole('combobox', { name: 'เลือกเวอร์ชัน' }).selectOption('1');
  await expect(pane.getByRole('region', { name: 'ความแตกต่างของร่าง' })).toContainText('หัวเรื่องสังเคราะห์');
  await pane.getByRole('button', { name: 'ประวัติเวอร์ชัน' }).click();
  await pane.getByRole('tab', { name: 'หน้ากระดาษ' }).click();
  const preview = page.frameLocator('iframe[title="ตัวอย่างหน้ากระดาษ"]');
  await expect(preview.getByText('หัวเรื่องสังเคราะห์')).toBeVisible();
  await expect(preview.locator('img[src^="data:image/png"]')).toHaveCount(1);
  const download = page.waitForEvent('download');
  await pane.getByRole('button', { name: 'ส่งออก', exact: true }).click();
  const archive = await JSZip.loadAsync(await readFile((await (await download).path())!));
  expect(await archive.file('word/document.xml')!.async('string')).toContain('<w:drawing>');
  expect(Object.keys(archive.files).some((name) => /^word\/media\/.+\.png$/.test(name))).toBe(true);
  expect(await pane.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
});

test('a form draft opens from its chat card while the review stays in the conversation', async ({ page }) => {
  await page.goto('/?demo=1');
  await menu(page, 'เครื่องมือร่างเอกสาร');
  await page.getByRole('button', { name: 'ร่างบันทึกข้อความ', exact: true }).click();
  await page.getByRole('textbox', { name: 'เรื่อง', exact: true }).fill('โครงการสังเคราะห์');
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  await page.getByRole('button', { name: 'ปิดร่าง', exact: true }).click();
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'เริ่มงาน', exact: true }).click();
  const card = page.getByRole('region', { name: 'ร่างเอกสาร', exact: true });
  await expect(card.getByRole('heading', { name: 'ขอบเขตของงาน (ตัวอย่าง)' })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByRole('region', { name: 'ผลตรวจร่าง' })).toContainText('ผลตรวจตัวอย่าง');
  await card.getByRole('button', { name: 'เปิดในผลงาน' }).click();
  const draft = page.getByRole('textbox', { name: 'ร่างเอกสาร', exact: true });
  await expect(draft).toContainText(/ขอบเขตของงาน \(ตัวอย่าง\)/);
  await expect(draft).not.toContainText(/ผลตรวจตัวอย่าง|document_review/);
  // As in Desktop, a later question is answered as chat and leaves the draft alone.
  await page.getByRole('button', { name: 'ปิดร่าง', exact: true }).click();
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('ลาพักร้อนสะสมได้กี่วัน');
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'เริ่มงาน', exact: true }).click();
  await expect(page.getByText('นี่คือคำตอบตัวอย่าง', { exact: false })).toBeVisible({ timeout: 15000 });
  await expect(card).toHaveCount(1);
});
test('the owning unit starts as the employee organization and stays editable', async ({ page }) => {
  await page.goto('/?demo=1');
  await menu(page, 'เครื่องมือร่างเอกสาร');
  const unit = page.getByRole('textbox', { name: /^หน่วยงานเจ้าของเรื่อง/ });
  await expect(unit).toHaveValue('STeP · ตัวอย่าง');
  await expect(page.getByText('ค่าเริ่มต้นจากองค์กรของคุณ', { exact: false })).toBeVisible();
  // The organization alone does not make a request; something about the work must be filled in.
  await expect(page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' })).toBeDisabled();
  await unit.fill('STeP · ตัวอย่าง ฝ่ายสังเคราะห์');
  await page
    .getByRole('textbox', { name: 'ชื่อเอกสาร / ชื่อโครงการ', exact: true })
    .fill('ครุภัณฑ์สังเคราะห์');
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toHaveValue(
    /STeP · ตัวอย่าง ฝ่ายสังเคราะห์/,
  );
});
test('media studio keeps prompt preparation local and offers no fabricated image result', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  await menu(page, 'สื่อภายใน');
  await expect(page.getByRole('button', { name: 'คัดลอก Prompt', exact: true })).toBeDisabled();
  await page.getByRole('textbox', { name: 'หัวข้อ', exact: true }).fill('แบ่งปันไอเดียในทีม');
  await page
    .getByRole('textbox', { name: 'ข้อมูลต้นเรื่อง', exact: true })
    .fill('ภาพประกอบสังเคราะห์สำหรับทดสอบ');
  await page
    .getByRole('textbox', { name: 'ข้อความบนสื่อ / ขั้นตอนที่ยืนยันแล้ว', exact: true })
    .fill('แบ่งปันไอเดียและช่วยกัน');
  await expect(page.getByRole('button', { name: 'คัดลอก Prompt', exact: true })).toBeEnabled();
  await expect(page.getByText(/ภาพตัวอย่างโครงวาง · ยังไม่ได้สร้างภาพ/)).toBeVisible();
  await expect(page.locator('.media-preview.generated')).toHaveCount(0);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'บันทึก Prompt', exact: true }).click();
  const contents = await readFile((await (await download).path())!, 'utf8');
  expect(contents).toContain('#FFC709');
  expect(contents).toContain('Never generate, redraw or imitate ANY logo');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
test('Skill details retain source version and can be searched by command', async ({ page }) => {
  await page.goto('/?demo=1');
  await menu(page, 'ศูนย์รวม Skill');
  await page.getByRole('textbox', { name: 'ค้นหา Skill', exact: true }).fill('tor-government');
  await expect(page.locator('.skill-card')).toHaveCount(1);
  await page.getByRole('button', { name: 'รายละเอียด ร่าง TOR ภาครัฐ', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('ต้นทาง: demo', { exact: true })).toBeVisible();
  await page.getByRole('dialog').getByText('อ่านคำแนะนำ Skill', { exact: true }).click();
  await expect(
    page.getByRole('dialog').getByText('คำแนะนำตัวอย่างเท่านั้น ไม่ใช่เอกสารองค์กร', { exact: true }),
  ).toBeVisible();
});
test('history search finds draft contents without sending a new AI request', async ({ page }) => {
  await page.goto('/?demo=1');
  await menu(page, 'เครื่องมือร่างเอกสาร');
  await page
    .getByRole('textbox', { name: 'ชื่อเอกสาร / ชื่อโครงการ', exact: true })
    .fill('needle-synthetic-50%');
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  await expect(page.getByRole('textbox', { name: 'ร่างเอกสาร', exact: true })).toContainText(
    /needle-synthetic/,
  );
  await menu(page, 'ค้นงานเก่า');
  await page.getByRole('textbox', { name: 'คำค้นงานเก่า', exact: true }).fill('needle-synthetic-50%');
  await page.getByRole('button', { name: 'ค้นหา', exact: true }).click();
  await expect(page.locator('.history-results button')).toHaveCount(1);
  await page.locator('.history-results button').click();
  await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'ร่างเอกสาร', exact: true })).toContainText(
    /needle-synthetic/,
  );
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI', exact: true })).toHaveValue('');
});
test('Desktop reference is searchable and dark theme remains accessible after reload', async ({ page }) => {
  await page.goto('/help?demo=1');
  await expect(page.getByRole('heading', { name: 'รู้จัก STeP AI', exact: true })).toBeVisible();
  await expect(page.locator('.feature-list article')).toHaveCount(32);
  await page.getByRole('textbox', { name: 'ค้นความสามารถ', exact: true }).fill('Vault');
  await expect(page.getByRole('heading', { name: 'Vault และบัญชีเว็บไซต์', exact: true })).toBeVisible();
  await theme(page, 'มืด');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('command search selects a page and desktop rail can collapse', async ({ page }, info) => {
  await page.goto('/?demo=1');
  await expect(page.getByRole('heading', { name: 'เริ่มจากเรื่องไหนดี' })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox', { name: 'ค้นหางานและคำสั่ง' }).fill('สื่อภายใน');
  await page.getByRole('dialog').getByRole('option', { name: 'สื่อภายใน', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'สื่อภายใน', exact: true })).toBeVisible();
  if (info.project.name === 'desktop') {
    await page.getByRole('button', { name: 'ย่อแถบงาน', exact: true }).click();
    await expect(page.locator('.sidebar.rail')).toHaveCSS('width', '60px');
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([]);
    await page.getByRole('button', { name: 'ขยายแถบงาน', exact: true }).click();
    await expect(page.locator('.sidebar.rail')).toHaveCount(0);
  }
});
test('new workflow pages fit the viewport and pass accessibility checks in both themes', async ({ page }) => {
  await page.goto('/?demo=1');
  for (const name of ['เครื่องมือร่างเอกสาร', 'สื่อภายใน', 'ศูนย์รวม Skill', 'ค้นงานเก่า']) {
    await menu(page, name);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([]);
    await theme(page, 'มืด');
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([]);
    await theme(page, 'สว่าง');
  }
});
test('chat composer and workflow forms show concrete Thai examples', async ({ page, isMobile }) => {
  await page.goto('/?demo=1');
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  const example = 'พิมพ์งานที่อยากให้ช่วย เช่น สรุปบันทึกประชุมนี้เป็นตาราง หรือพิมพ์ / เพื่อเลือก Skill';
  if (isMobile) {
    await expect(composer).toHaveAttribute('placeholder', 'ถาม STeP AI');
    await expect(composer).toHaveAccessibleDescription(example);
    await page.getByRole('button', { name: 'ตัวช่วยเริ่มงาน' }).tap();
    await expect(page.getByRole('dialog').getByText(example)).toBeVisible();
    await page.keyboard.press('Escape');
  } else await expect(composer).toHaveAttribute('placeholder', example);
  await menu(page, 'สื่อภายใน');
  await expect(page.getByRole('textbox', { name: 'หัวข้อ', exact: true })).toHaveAttribute(
    'placeholder',
    'เช่น วิธีใช้ตู้ประชุม หรือประกาศเปลี่ยนพื้นที่ทำงาน',
  );
  await expect(page.getByRole('textbox', { name: 'ข้อมูลต้นเรื่อง', exact: true })).toHaveAttribute(
    'placeholder',
    'บอกสารสำคัญ ขั้นตอน หรือรายละเอียดที่ต้องมี',
  );
  await menu(page, 'เครื่องมือร่างเอกสาร');
  await expect(page.getByRole('textbox', { name: 'ชื่อเอกสาร / ชื่อโครงการ', exact: true })).toHaveAttribute(
    'placeholder',
    'เช่น จ้างพัฒนาระบบจองห้องประชุม (เว้นไว้ได้)',
  );
  await page.getByRole('button', { name: 'ร่างบันทึกข้อความ', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'เรื่อง', exact: true })).toHaveAttribute(
    'placeholder',
    'เช่น ขออนุมัติจัดอบรมการใช้ AI ในงานเอกสาร (เว้นไว้ได้)',
  );
  await page.getByRole('button', { name: 'ร่างหนังสือราชการ', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /^วันปิดตอบรับ/ })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'ชนิด / เรื่อง', exact: true }).selectOption('invitation');
  // As on Desktop, an invitation asks for its own details: the addressee's position and the RSVP deadline.
  await expect(page.getByRole('textbox', { name: /^วันปิดตอบรับ/ })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'ตำแหน่ง / หน่วยงานผู้รับ', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'เรื่อง', exact: true })).toHaveAttribute(
    'placeholder',
    'เช่น ขอเชิญเข้าร่วมกิจกรรมแลกเปลี่ยนผลงาน (เว้นไว้ได้)',
  );
  await page.getByRole('textbox', { name: 'เรื่อง', exact: true }).fill('เชิญร่วมประชุมสังเคราะห์');
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  await expect(composer).toHaveAttribute(
    'placeholder',
    'พิมพ์สิ่งที่อยากแก้ในเอกสารนี้ เช่น ระยะเวลาดำเนินการ 90 วัน หรือถามเกี่ยวกับร่างได้',
  );
});
test('document tools offer Desktop’s other documents and every project and TOR kind', async ({ page }) => {
  await page.goto('/?demo=1');
  await menu(page, 'เครื่องมือร่างเอกสาร');
  const kind = page.getByRole('combobox', { name: 'ชนิด / เรื่อง', exact: true });
  await expect(kind.getByRole('option')).toHaveCount(7);
  await page.getByRole('button', { name: 'ร่างโครงการ', exact: true }).click();
  await expect(kind.getByRole('option', { name: /Logframe 4×4/ })).toHaveCount(1);
  await expect(kind.getByRole('option')).toHaveCount(5);
  await page.getByRole('button', { name: 'ร่างเอกสารอื่น', exact: true }).click();
  await kind.selectOption('custom');
  await page.getByRole('textbox', { name: /^ประเภทหรือชื่อแบบที่ต้องการ/ }).fill('สรุปผลการอบรมสังเคราะห์');
  // A form keeps its values while another document is open, as on Desktop.
  await page.getByRole('button', { name: 'ร่าง TOR', exact: true }).click();
  await page.getByRole('button', { name: 'ร่างเอกสารอื่น', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /^ประเภทหรือชื่อแบบที่ต้องการ/ })).toHaveValue(
    'สรุปผลการอบรมสังเคราะห์',
  );
  await expect(page.getByRole('button', { name: 'แนบต้นเรื่อง / แบบฟอร์มหน่วยงาน' })).toBeVisible();
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toHaveValue(/ระบุประเภทเอง/);
});
