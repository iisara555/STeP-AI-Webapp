import { test, expect } from '@playwright/test';

// Settings → แอปอื่น shows each app's own logo when the administrator's file gives one (docs/mcp-connectors.md),
// and the generic app icon otherwise. The test Gateway has no apps, so a routed answer stands for one that has.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };

const credential = (subject: string, email: string) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email, exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
};

// A synthetic 1×1 PNG: no real app's logo in the repository.
const LOGO =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('an app with a logo shows it; one without keeps the generic icon', async ({ page }) => {
  const session = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers,
    data: { credential: credential('e2e-employee', 'e2e@step.example') },
  });
  expect(session.ok()).toBe(true);
  await page.route(`${GATEWAY}/api/connectors`, (route) =>
    route.fulfill({
      json: {
        configured: true,
        apps: [
          {
            id: 'notes',
            label: 'Notes',
            description: 'บันทึกของทีม',
            shared: false,
            status: 'none',
            icon: LOGO,
          },
          { id: 'org', label: 'ข้อมูลองค์กร', shared: true, status: 'org' },
        ],
      },
    }),
  );

  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'แอปอื่น' }).click();
  const notes = page.locator('.settings-card', { hasText: 'Notes' });
  await expect(notes.locator('.service-icon.app-logo img')).toHaveAttribute('src', LOGO);
  // Decorative: the name beside it already says which app, so a reader does not hear it twice.
  await expect(notes.locator('.service-icon')).toHaveAttribute('aria-hidden', 'true');
  const org = page.locator('.settings-card', { hasText: 'ข้อมูลองค์กร' });
  await expect(org.locator('.service-icon svg')).toBeVisible();
  await expect(org.locator('.service-icon img')).toHaveCount(0);
});
