import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { createVercelStatelessServer, type StatelessVercelServerInstance } from './vercelStatelessServer.js';

let server: StatelessVercelServerInstance;
let base = '';

test.beforeAll(async () => {
  server = createVercelStatelessServer({ clientDistDir: resolve('dist/client') });
  base = (await server.start(0, '127.0.0.1')).url;
});
test.afterAll(async () => server.close());

test('the first screen links to the privacy page in both languages, and it fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(base);
  const [vi] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('privacy-link').click()]);
  await expect(vi.getByRole('heading', { level: 1 })).toHaveText('Quyền riêng tư');
  expect(new URL(vi.url()).pathname).toBe('/quyen-rieng-tu.html');

  await vi.getByRole('link', { name: 'English' }).click();
  await expect(vi.getByRole('heading', { level: 1 })).toHaveText('Privacy');
  await expect(vi.getByRole('link', { name: 'm2mhung@gmail.com' })).toHaveAttribute('href', 'mailto:m2mhung@gmail.com');
  for (const path of ['/quyen-rieng-tu.html', '/privacy.html']) {
    await vi.goto(base + path);
    expect(await vi.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path).toBe(true);
  }

  await page.evaluate(() => localStorage.setItem('nnc_lang', 'en'));
  await page.reload();
  await expect(page.getByTestId('privacy-link')).toHaveAttribute('href', '/privacy.html');
});
