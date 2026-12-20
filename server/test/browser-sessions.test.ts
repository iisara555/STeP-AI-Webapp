import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { chromium, type Browser } from 'playwright-core';
import { BrowserSessions } from '../src/browser/sessions.ts';

// Real Chromium against a local page. Skipped where no Chromium is installed (some CI jobs).
const executable = [
  process.env.CHROMIUM_PATH,
  chromium.executablePath(),
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
]
  .filter((p): p is string => Boolean(p))
  .find((p) => {
    try {
      return existsSync(p);
    } catch {
      return false;
    }
  });
const owner = createHash('sha256').update('user|ws|chat').digest('hex').slice(0, 32);
const other = createHash('sha256').update('someone-else').digest('hex').slice(0, 32);

const PAGES: Record<string, string> = {
  '/': `<!doctype html><title>Cafe</title><h1>เมนู</h1>
    <ul><li><h3>Americano 60 บาท</h3><button id="add">เพิ่มลงตะกร้า</button></li></ul>
    <form method="post" action="/order"><input name="note" type="text" aria-label="หมายเหตุ">
    <button type="submit">สั่งซื้อ</button></form><p id="cart">ตะกร้า: 0</p>
    <script>let n=0;document.getElementById('add').onclick=()=>{document.getElementById('cart').textContent='ตะกร้า: '+(++n)};
    document.querySelector('form').onsubmit=e=>{e.preventDefault();document.getElementById('cart').textContent='ส่งแล้ว: '+document.querySelector('[name=note]').value};</script>`,
  '/login': `<!doctype html><title>Sign in</title><form method="post"><input name="username"><input type="password" name="pw"><button>เข้าสู่ระบบ</button></form>`,
  '/code': `<!doctype html><title>Code</title><form method="post" action="/done"><label>รหัสยืนยัน <input name="otp" autocomplete="one-time-code"></label><button>ยืนยัน</button></form>
    <script>document.querySelector('[name=otp]').addEventListener('input',e=>{document.title='got '+e.target.value.length})</script>`,
};
/** What the sign-in form posted, for the Vault test. */
const posted: string[] = [];

async function withSite(run: (base: string, sessions: BrowserSessions) => Promise<void>) {
  const server = createServer((req, res) => {
    if (req.method === 'POST') {
      let data = '';
      req.on('data', (chunk) => (data += chunk));
      req.on('end', () => {
        posted.push(data);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><title>Home</title><p>ยินดีต้อนรับ</p>');
      });
      return;
    }
    const body = PAGES[req.url || '/'];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body || 'not found');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  let browser: Promise<Browser> | undefined;
  const sessions = new BrowserSessions({
    browser: () =>
      (browser ??= chromium.launch({ executablePath: executable, headless: true, args: ['--no-sandbox'] })),
    assertDestination: async (url) => {
      if (!url.startsWith(`http://127.0.0.1:${port}/`)) throw new Error('WEB_ADDRESS_BLOCKED');
      return url;
    },
    allowHttpVault: true,
  });
  try {
    await run(`http://127.0.0.1:${port}`, sessions);
  } finally {
    await sessions.closeAll();
    await (await browser)?.close();
    server.close();
  }
}

test(
  'task browser: open, click by ref, fill, stale refs, final step flag, owner isolation',
  { skip: !executable },
  async () => {
    await withSite(async (base, sessions) => {
      const first = await sessions.open(owner, base + '/');
      assert.equal(first.title, 'Cafe');
      assert.equal(first.requiresManualLogin, false);
      const add = first.elements.find((e) => e.label === 'เพิ่มลงตะกร้า');
      assert.ok(add, 'button has a ref');
      assert.equal(add.context, 'Americano 60 บาท');

      // Another conversation cannot see or touch this tab.
      assert.deepEqual(sessions.tabs(other), []);
      await assert.rejects(sessions.read(other, first.tab), /BROWSER_CLOSED/);

      const described = await sessions.describe(owner, first.tab, first.snapshot, [add.ref]);
      assert.equal(described.final, false);
      await sessions.click(owner, first.tab, first.snapshot, add.ref);
      // The snapshot was used: the same ref is now stale.
      await assert.rejects(sessions.click(owner, first.tab, first.snapshot, add.ref), /BROWSER_STALE_TARGET/);
      const second = await sessions.read(owner, first.tab);
      assert.match(second.text, /ตะกร้า: 1/);

      const note = second.elements.find((e) => e.label === 'หมายเหตุ');
      const order = second.elements.find((e) => e.label === 'สั่งซื้อ');
      assert.ok(note?.editable && order);
      assert.equal((await sessions.describe(owner, first.tab, second.snapshot, [order.ref])).final, true);
      await sessions.fill(owner, first.tab, second.snapshot, [{ ref: note.ref, value: 'ไม่หวาน' }]);
      const third = await sessions.read(owner, first.tab);
      const submit = third.elements.find((e) => e.label === 'สั่งซื้อ')!;
      const clicked = await sessions.click(owner, first.tab, third.snapshot, submit.ref);
      assert.equal(clicked.final, true);
      assert.match((await sessions.read(owner, first.tab)).text, /ส่งแล้ว: ไม่หวาน/);

      // Opening the same site again returns the same tab.
      const again = await sessions.open(owner, base + '/');
      assert.equal(again.tab, first.tab);
      assert.equal(again.reused, true);

      const shot = await sessions.screenshot(owner, first.tab);
      assert.equal(shot[0], 0xff);
      assert.equal(shot[1], 0xd8);
      await sessions.close(owner, first.tab);
      assert.deepEqual(sessions.tabs(owner), []);
    });
  },
);

test(
  'task browser: a sign-in page hides its controls; take-over typing reaches the page',
  { skip: !executable },
  async () => {
    await withSite(async (base, sessions) => {
      const login = await sessions.open(owner, base + '/login');
      assert.equal(login.requiresManualLogin, true);
      assert.deepEqual(login.elements, []);
      assert.equal(login.text, '');
      await assert.rejects(sessions.open(owner, 'http://10.0.0.1/'), /WEB_ADDRESS_BLOCKED/);
      await assert.rejects(
        sessions.input(owner, login.tab, { type: 'key', key: 'Control+A' }),
        /INVALID_INPUT/,
      );
      await assert.rejects(
        sessions.input(owner, login.tab, { type: 'click', x: 5000, y: 1 }),
        /INVALID_INPUT/,
      );
      await sessions.input(owner, login.tab, { type: 'key', key: 'Tab' });
      await sessions.input(owner, login.tab, { type: 'text', text: 'staff01' });
      assert.equal(sessions.tabs(owner).length, 1);
    });
  },
);

test(
  'Vault: a saved sign-in goes in as arguments, signs in, and the AI waits while a password sits in the page',
  { skip: !executable },
  async () => {
    await withSite(async (base, sessions) => {
      const login = await sessions.open(owner, base + '/login');
      const form = await sessions.vaultForm(owner, login.tab, 'login');
      assert.deepEqual(form.fields, ['username', 'password']);
      // Another conversation cannot use this tab's form.
      assert.throws(() => sessions.vaultTarget(other, login.tab), /BROWSER_CLOSED/);

      // Filled without signing in: the AI may not click or type on the page until the password is gone.
      const filled = await sessions.vaultFill(
        owner,
        login.tab,
        form,
        { username: 'staff01', password: 'p@ss"; alert(1)//' },
        false,
      );
      assert.equal(filled.status, 'filled');
      const page = await sessions.read(owner, login.tab);
      assert.equal(page.requiresManualLogin, true);
      await assert.rejects(
        sessions.fill(owner, login.tab, page.snapshot, [{ ref: 'e1', value: 'x' }]),
        /BROWSER_VAULT_SENSITIVE/,
      );

      // A form checked before the page changed is left alone.
      const stale = await sessions.vaultFill(
        owner,
        login.tab,
        { ...form, fingerprint: 'other' },
        { username: 'a', password: 'b' },
        true,
      );
      assert.equal(stale.status, 'changed');
      assert.deepEqual(stale.filledFields, []);
      assert.equal(posted.length, 0);

      const fresh = await sessions.vaultForm(owner, login.tab, 'login');
      const signedIn = await sessions.vaultFill(
        owner,
        login.tab,
        fresh,
        { username: 'staff01', password: 'p@ss"; alert(1)//' },
        true,
      );
      assert.equal(signedIn.submitted, true);
      assert.equal(signedIn.navigated, true);
      assert.equal(posted.at(-1), 'username=staff01&pw=p%40ss%22%3B+alert%281%29%2F%2F');
      assert.match((await sessions.read(owner, login.tab)).text, /ยินดีต้อนรับ/);
      // The form is gone, so there is nothing to fill.
      await assert.rejects(sessions.vaultForm(owner, login.tab, 'login'), /VAULT_FORM_UNSUPPORTED/);

      const code = await sessions.open(owner, base + '/code');
      const box = await sessions.vaultForm(owner, code.tab, 'code');
      assert.equal(box.fields, 1);
      await assert.rejects(sessions.vaultCode(owner, code.tab, box, '12;3'), /INVALID_INPUT/);
      assert.equal((await sessions.vaultCode(owner, code.tab, box, '123456')).status, 'filled');
      const titles = await sessions.tabsWithTitles(owner);
      assert.equal(titles.find((t) => t.tab === code.tab)?.title, 'got 6');
    });
  },
);
