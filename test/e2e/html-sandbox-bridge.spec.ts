import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { buildInteractiveHtmlDocument } from '../../web/src/html-sandbox.ts';

test('A3: trusted separate-origin wrapper receives HTML and keeps artifact opaque', async ({ page }) => {
  const app = 'https://app.example.test';
  const sandbox = 'https://sandbox.example.test';
  const wrapper = readFileSync('web/public/html-sandbox.html', 'utf8');
  const html = buildInteractiveHtmlDocument(
    '<button id="action">Run</button><output id="result"></output><script>' +
      'document.getElementById("action").onclick=()=>{' +
      'let denied=false;try{parent.document.body}catch(e){denied=true}' +
      'document.getElementById("result").textContent=denied?"isolated":"unsafe"}' +
      '</script>',
  );
  // Synthetic origins only: fulfill all requests locally, never contact these hosts.
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === sandbox && url.pathname === '/html-sandbox.html') {
      await route.fulfill({ contentType: 'text/html', body: wrapper });
    } else if (url.origin === app && url.pathname === '/') {
      await route.fulfill({
        contentType: 'text/html',
        body: '<iframe id="outer" sandbox="allow-scripts allow-same-origin"></iframe>',
      });
    } else {
      await route.abort();
    }
  });
  await page.goto(app);
  await page.evaluate(
    ({ app, sandbox, html }) => {
      const frame = document.querySelector<HTMLIFrameElement>('#outer')!;
      frame.onload = () => {
        frame.contentWindow?.postMessage({ type: 'step-render-html', html }, sandbox);
      };
      frame.src = sandbox + '/html-sandbox.html?parentOrigin=' + encodeURIComponent(app);
    },
    { app, sandbox, html },
  );
  const inner = page.frameLocator('#outer').frameLocator('#stage');
  await inner.getByRole('button', { name: 'Run' }).click();
  await expect(inner.locator('#result')).toHaveText('isolated');
  await expect(page.frameLocator('#outer').locator('#stage')).toHaveAttribute('sandbox', 'allow-scripts');
  // A message from the artifact itself must not replace its parent's content.
  await inner.locator('#action').evaluate((el) => {
    el.ownerDocument.defaultView?.parent.postMessage(
      { type: 'step-render-html', html: '<p>wrong source</p>' },
      '*',
    );
  });
  await expect(inner.locator('#result')).toHaveText('isolated');
});
