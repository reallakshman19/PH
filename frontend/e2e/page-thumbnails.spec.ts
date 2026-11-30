import { expect, test, type Page } from '@playwright/test';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 900 } });

type Color = [number, number, number];
const red: Color = [255, 0, 0];
const green: Color = [0, 255, 0];
const blue: Color = [0, 0, 255];
const magenta: Color = [255, 0, 255];
const yellow: Color = [255, 255, 0];

async function coloredPdf(colors: Color[]) {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  for (const [r, g, b] of colors) {
    const sheet = pdf.addPage([360, 480]);
    sheet.drawRectangle({ x: 0, y: 0, width: 360, height: 480, color: rgb(r / 255, g / 255, b / 255) });
  }
  return Buffer.from(await pdf.save());
}

async function openPdf(page: Page, colors = [red, green, blue]) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'primary.pdf', mimeType: 'application/pdf', buffer: await coloredPdf(colors) });
  await page.getByRole('button', { name: 'Pages', exact: true }).click();
  await expectThumbnail(page, 1, red);
}

const thumbnail = (page: Page, number: number) => page.locator(`#thumbnail-${number}`);
const pageCounter = (page: Page, count: number) => page.getByRole('textbox', { name: new RegExp(`Page \\d+ of ${count}$`) });

async function recordThumbnailAnimations(page: Page) {
  await page.evaluate(() => {
    document.documentElement.dataset.animatedThumbnails = '';
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const animation = animate.call(this, keyframes, options);
      const frames = (animation.effect as KeyframeEffect | null)?.getKeyframes();
      if (this.id.startsWith('thumbnail-') && Number(frames?.at(-1)?.opacity) === 0) {
        document.documentElement.dataset.animatedThumbnails += `${this.id} `;
      }
      return animation;
    };
  });
}

async function expectThumbnail(page: Page, number: number, color: Color) {
  await expect.poll(() => thumbnail(page, number).evaluate((card) => {
    const image = card.querySelector('img');
    if (!image?.complete || image.naturalWidth === 0) return null;

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, Math.floor(image.naturalWidth / 2), Math.floor(image.naturalHeight / 2), 1, 1, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((channel) => channel > 128 ? 255 : 0);
  }), { timeout: 12_000 }).toEqual(color);
}

test('Insert PDF After refreshes the inserted and shifted page thumbnails', async ({ page }) => {
  await openPdf(page);
  await expectThumbnail(page, 2, green);
  await expectThumbnail(page, 3, blue);

  await thumbnail(page, 2).click({ button: 'right' });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByText('Insert PDF After...', { exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'donor.pdf', mimeType: 'application/pdf', buffer: await coloredPdf([magenta, yellow]) });
  const dialog = page.getByRole('dialog', { name: 'Insert Pages from PDF' });
  await dialog.getByRole('button', { name: 'Insert Pages', exact: true }).click();
  await expect(pageCounter(page, 5)).toBeVisible();

  await expectThumbnail(page, 2, green);
  await expectThumbnail(page, 3, magenta);
  await expectThumbnail(page, 4, yellow);
  const pageField = pageCounter(page, 5);
  await pageField.fill('5');
  await pageField.press('Enter');
  await expectThumbnail(page, 5, blue);
});

test('Organize Delete confirms the page, cancels cleanly and animates confirmed removal', async ({ page }) => {
  await openPdf(page);
  await page.getByRole('tab', { name: 'Organize', exact: true }).click();
  await thumbnail(page, 2).click();
  await recordThumbnailAnimations(page);

  const remove = page.getByRole('button', { name: 'Delete selected or current pages' });
  const dialog = page.getByRole('dialog', { name: 'Delete page?' });
  await remove.click();
  await expect(dialog).toContainText('Page 2 will be removed');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(pageCounter(page, 3)).toBeVisible();
  await expectThumbnail(page, 2, green);
  await expect(page.locator('html')).toHaveAttribute('data-animated-thumbnails', '');

  await remove.click();
  await dialog.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-animated-thumbnails', 'thumbnail-2 ');
  await expect(pageCounter(page, 2)).toBeVisible();
  await expectThumbnail(page, 1, red);
  await expectThumbnail(page, 2, blue);
});

test('Thumbnail context menu confirms and animates every selected page', async ({ page }) => {
  await openPdf(page, [red, green, blue, yellow]);
  await thumbnail(page, 2).click();
  await thumbnail(page, 3).click({ modifiers: ['Shift'] });
  await thumbnail(page, 2).click({ button: 'right' });
  await recordThumbnailAnimations(page);
  await page.getByRole('button', { name: 'Delete Pages', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Delete 2 pages?' });
  await expect(dialog).toContainText('Pages 2, 3 will be removed');
  await dialog.getByRole('button', { name: 'Delete 2 pages', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-animated-thumbnails', 'thumbnail-2 thumbnail-3 ');
  await expect(pageCounter(page, 2)).toBeVisible();
  await expectThumbnail(page, 1, red);
  await expectThumbnail(page, 2, yellow);
});

test('Thumbnail toolbar confirms deletion with reduced motion enabled', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openPdf(page);
  await thumbnail(page, 2).click();
  await recordThumbnailAnimations(page);
  await page.getByRole('button', { name: 'Delete pages', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Delete page?' });
  await expect(dialog).toContainText('Page 2 will be removed');
  await dialog.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(pageCounter(page, 2)).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-animated-thumbnails', '');
  await expectThumbnail(page, 2, blue);
});
