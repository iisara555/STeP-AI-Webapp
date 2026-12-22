import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  inAppBrowser,
  lineExternalUrl,
  organizationDomain,
  outsideDomain,
  withoutLineFlag,
} from '../web/src/sign-in-account.ts';

test('the organization domain hint is one plain domain or nothing', () => {
  assert.equal(organizationDomain(' Example.TEST '), 'example.test');
  assert.equal(organizationDomain(''), undefined);
  assert.equal(organizationDomain(undefined), undefined);
  assert.equal(organizationDomain('a.test b.test'), undefined);
  assert.equal(organizationDomain('example'), undefined);
});

test('a personal account is outside the domain; without a domain the Gateway alone decides', () => {
  assert.equal(outsideDomain('someone@gmail.test', 'example.test'), true);
  assert.equal(outsideDomain('Someone@Example.test', 'example.test'), false);
  assert.equal(outsideDomain('someone@sub.example.test', 'example.test'), true);
  assert.equal(outsideDomain('', 'example.test'), true);
  assert.equal(outsideDomain('someone@gmail.test', undefined), false);
});

test('only apps that name themselves count as in-app browsers', () => {
  const line =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.20.0';
  const facebook =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/490.0.0.0;]';
  const webView =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36';
  const chrome =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
  // An installed web app on an iPhone has no Safari token; it must still get Google's button.
  const homeScreen =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
  assert.equal(inAppBrowser(line), 'line');
  assert.equal(inAppBrowser(facebook), 'other');
  assert.equal(inAppBrowser(webView), 'other');
  assert.equal(inAppBrowser(chrome), null);
  assert.equal(inAppBrowser(homeScreen), null);
});

test("LINE's open-outside flag is added once and removed in the phone's browser", () => {
  const outside = lineExternalUrl('https://web.example.test/chat?demo=1#x');
  assert.equal(outside, 'https://web.example.test/chat?demo=1&openExternalBrowser=1#x');
  assert.equal(lineExternalUrl(outside!), null);
  assert.equal(withoutLineFlag(outside!), 'https://web.example.test/chat?demo=1#x');
  assert.equal(withoutLineFlag('https://web.example.test/'), null);
});
