import { chromium } from '@playwright/test';

const url = new URL(process.argv[2] ?? 'http://127.0.0.1:4173/Pdf-Hub/');
const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
    : {}),
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const failures = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('response', (response) => {
    const target = new URL(response.url());
    if (target.origin === url.origin
        && response.status() >= 400) {
      failures.push(response.status() + ' ' + target.pathname);
    }
  });
  const response = await page.goto(url.href, { waitUntil: 'load', timeout: 60_000 });
  if (!response?.ok()) throw new Error('Production entry point did not return HTTP 200');
  await page.getByTestId('theme-toggle').waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForFunction(() => document.title === 'DocPlane');
  await page.waitForFunction(() => {
    const icon = document.querySelector('[data-testid="docspace-brand-icon"]');
    return icon instanceof HTMLImageElement && icon.complete && icon.naturalWidth > 0;
  });
  const icon = await page.getByTestId('docspace-brand-icon').evaluate(img => ({ src: img.currentSrc, width: img.naturalWidth }));
  const favicon = await page.locator('link[rel="icon"]').evaluate(link => link.href);
  if (icon.width !== 128 || icon.src !== favicon || new URL(favicon).pathname !== new URL('docplane-icon.png', url).pathname) {
    throw new Error('DocPlane header and favicon did not load the shared icon');
  }
  if (failures.length) throw new Error('Production page errors: ' + failures.join('; '));
  console.log('Production DocPlane shell loaded at ' + url.pathname);
} finally {
  await browser.close();
}
