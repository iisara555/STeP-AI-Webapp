// Automated security regression tests (Phase 4 — P0 HTML / SVG / Mermaid Sandbox Isolation).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  INTERACTIVE_PREVIEW_CSP,
  STATIC_PREVIEW_CSP,
  buildInteractiveHtmlDocument,
  buildStaticHtmlDocument,
  isForbiddenNetworkUrl,
  resolveSandboxOrigin,
  sanitizeStaticSvgStrict,
  splitMarkdownHtmlBlocks,
} from '../web/src/html-sandbox.ts';

test('SEC-006: buildStaticHtmlDocument defeats <!-- <head> --> CSP bypass, scripts, event handlers, and external network calls', () => {
  const hostile = [
    '<!doctype html>',
    '<!-- <head> -->',
    '<html><head>',
    '<meta http-equiv="Content-Security-Policy" content="default-src *">',
    '<link rel="stylesheet" href="https://evil.example/steal.css">',
    '<style>@import url("http://169.254.169.254/latest/meta-data/"); body { background: url(https://evil.example/bg.png); }</style>',
    '</head><body>',
    '<h1>รายงาน</h1>',
    '<script>fetch("http://127.0.0.1:8787/api/workspaces")</script>',
    '<img src="https://evil.example/pixel.png" onerror="alert(1)">',
    '<a href="javascript:alert(document.cookie)">click</a>',
    '<iframe srcdoc="<script>top.location=1</script>"></iframe>',
    '<form action="https://evil.example/phish"><input name="tok"></form>',
    '</body></html>',
  ].join('\n');

  const out = buildStaticHtmlDocument(hostile);
  assert.ok(out.includes(STATIC_PREVIEW_CSP), 'Static CSP must be present at real head root');
  assert.ok(!out.includes('<!--'), 'HTML comments must be stripped');
  assert.ok(!/<script\b/i.test(out));
  assert.ok(!/<iframe\b/i.test(out));
  assert.ok(!/<form\b/i.test(out));
  assert.ok(!/<link\b/i.test(out));
  assert.ok(!/onerror\s*=/i.test(out));
  assert.ok(!/javascript:/i.test(out));
  assert.ok(!out.includes('evil.example'));
  assert.ok(!out.includes('169.254.169.254'));
  assert.ok(!out.includes('127.0.0.1'));
  assert.ok(out.includes('<h1>รายงาน</h1>'), 'Legitimate content stays intact');
});

test('SEC-006: sanitizeStaticSvgStrict strips <svg/onload=...>, SMIL animations, foreignObject, and external refs', () => {
  const hostileSvg = `<!-- <svg> --><svg/onload="alert(1)" xmlns="http://www.w3.org/2000/svg">
    <script>alert(2)</script>
    <foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><img src=x onerror=alert(3)></body></foreignObject>
    <animate onbegin="alert(4)" attributeName="x" dur="1s"/>
    <use href="https://evil.example/x.svg#a"/>
    <rect width="100" height="40" fill="#2563eb"/>
  </svg>`;
  const clean = sanitizeStaticSvgStrict(hostileSvg);
  assert.ok(clean.startsWith('<svg'));
  assert.ok(clean.endsWith('</svg>'));
  assert.ok(!/onload/i.test(clean));
  assert.ok(!/onbegin/i.test(clean));
  assert.ok(!/onerror/i.test(clean));
  assert.ok(!/<script/i.test(clean));
  assert.ok(!/foreignObject/i.test(clean));
  assert.ok(!/<animate/i.test(clean));
  assert.ok(!/<use/i.test(clean));
  assert.ok(!clean.includes('evil.example'));
  assert.ok(clean.includes('<rect width="100" height="40" fill="#2563eb"/>'));
});

test('SEC-006: buildInteractiveHtmlDocument defeats <!-- <head> --> bypass and locks down connect-src/form-action/base-uri', () => {
  const payload =
    '<!doctype html><!-- <head> --><html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><base href="https://evil.example/"></head><body><button id="b">OK</button><script>document.getElementById("b").onclick=()=>{}</script></body></html>';
  const out = buildInteractiveHtmlDocument(payload);
  assert.ok(out.includes(INTERACTIVE_PREVIEW_CSP));
  assert.ok(!out.includes('default-src *'));
  assert.ok(!/<base\b/i.test(out));
  // CSP meta appears immediately inside the real <head> tag (not inside any comment)
  assert.match(
    out,
    /<head>\s*<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';/,
  );
  assert.ok(out.includes('document.getElementById("b")'), 'Interactive inline JS still works inside sandbox');
});

test('SEC-006: resolveSandboxOrigin enforces strict separate origin and fail-closed defaults', () => {
  assert.equal(resolveSandboxOrigin('', 'https://ai.step.cmu.ac.th'), null);
  // Same origin MUST be rejected
  assert.equal(resolveSandboxOrigin('https://ai.step.cmu.ac.th', 'https://ai.step.cmu.ac.th'), null);
  // Plain HTTP non-local MUST be rejected
  assert.equal(resolveSandboxOrigin('http://sandbox.step.cmu.ac.th', 'https://ai.step.cmu.ac.th'), null);
  // javascript: / credentials MUST be rejected
  assert.equal(resolveSandboxOrigin('javascript:alert(1)', 'https://ai.step.cmu.ac.th'), null);
  assert.equal(
    resolveSandboxOrigin('https://user:pass@sandbox.step.cmu.ac.th', 'https://ai.step.cmu.ac.th'),
    null,
  );
  // Distinct HTTPS origin succeeds
  assert.equal(
    resolveSandboxOrigin('https://sandbox.step.cmu.ac.th/ignored', 'https://ai.step.cmu.ac.th'),
    'https://sandbox.step.cmu.ac.th',
  );
  // Distinct localhost port in dev succeeds
  assert.equal(
    resolveSandboxOrigin('http://127.0.0.1:4174', 'http://127.0.0.1:4173'),
    'http://127.0.0.1:4174',
  );
});

test('SEC-006: isForbiddenNetworkUrl blocks localhost, RFC1918, Tailscale CGNAT, and cloud metadata', () => {
  for (const blocked of [
    'http://localhost:10000/',
    'http://127.0.0.1:8787/api/workspaces',
    'http://[::1]:8895/healthz',
    'http://10.0.0.5/mis',
    'http://172.16.1.10/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.10.20:10000/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'file:///etc/passwd',
  ]) {
    assert.equal(isForbiddenNetworkUrl(blocked), true, `Expected ${blocked} to be forbidden`);
  }
  assert.equal(isForbiddenNetworkUrl('https://www.step.cmu.ac.th/'), false);
});

test('SEC-006: splitMarkdownHtmlBlocks isolates fenced html/svg and neutralizes mermaid in untrusted files', () => {
  const md = ['# Title', '```html', '<div>Hi</div>', '```', '```mermaid', 'graph TD; A-->B;', '```'].join(
    '\n',
  );

  const normal = splitMarkdownHtmlBlocks(md, { untrusted: false });
  assert.equal(normal.length, 3);
  assert.equal(normal[1].kind, 'preview');
  assert.equal(normal[1].kind === 'preview' && normal[1].language, 'html');
  assert.ok(normal[2].kind === 'markdown' && normal[2].text.includes('```mermaid'));

  const untrusted = splitMarkdownHtmlBlocks(md, { untrusted: true });
  assert.equal(untrusted[1].kind, 'preview');
  assert.ok(untrusted[2].kind === 'markdown' && !untrusted[2].text.includes('```mermaid'));
  assert.ok(untrusted[2].kind === 'markdown' && untrusted[2].text.includes('```text'));
});

test('SEC-006: web/public/html-sandbox.html enforces allow-scripts without allow-same-origin and connect-src none', () => {
  const html = readFileSync('web/public/html-sandbox.html', 'utf8');
  assert.match(html, /sandbox="allow-scripts"/);
  assert.ok(!html.includes('allow-same-origin'));
  assert.ok(!html.includes('allow-top-navigation'));
  assert.ok(!html.includes('allow-forms'));
  assert.ok(html.includes("connect-src 'none'"));
});
