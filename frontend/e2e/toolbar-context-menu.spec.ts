import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { openCanvasWorkspace } from './fixtures/enggTools';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ hasTouch: true });

const toolbarMenu = (page: Page) => page.getByRole('menu', { name: 'Toolbar options' });
const restore = (page: Page) => page.getByRole('button', { name: 'Restore toolbar', exact: true });

async function openPdf(page: Page) {
  await stubNativeFilePickers(page);
  const pdf = await PDFDocument.create();
  pdf.addPage([420, 320]).drawText('Toolbar behavior test');
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'toolbar-context.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible({ timeout: 15_000 });
}

test('desktop ribbon right-click collapses commands without hiding Find or document navigation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  await openPdf(page);
  const row = page.getByTestId('toolbar-band');
  const view = page.getByTestId('top-nav').getByRole('tab', { name: 'View' });
  await view.click();
  const heightBefore = (await page.getByTestId('document-workspace').boundingBox())!.height;
  await view.click({ button: 'right' });
  await expect(toolbarMenu(page)).toBeVisible();
  await expect(toolbarMenu(page).getByRole('menuitem', { name: 'Hide toolbar' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(toolbarMenu(page)).toHaveCount(0);
  await expect(view).toBeFocused();
  await page.keyboard.press('Shift+F10');
  await toolbarMenu(page).getByRole('menuitem', { name: 'Hide toolbar' }).click();
  await expect(row).toBeHidden();
  await expect(restore(page)).toBeFocused();
  expect((await page.getByTestId('document-workspace').boundingBox())!.height).toBeGreaterThan(heightBefore);
  await expect(view).toBeVisible();
  await page.keyboard.press('Control+f');
  const find = page.getByRole('searchbox', { name: 'Find in document' });
  await expect(find).toBeFocused();
  // A native context menu would open on trusted input events. Query the event
  // contract here without leaving Chrome's own context menu open in the test.
  expect(await find.evaluate(input => input.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2,
  })))).toBe(true);
  expect(await page.locator('[data-page="1"]').evaluate(sheet => sheet.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2,
  })))).toBe(true);
  await expect(toolbarMenu(page)).toHaveCount(0);
  await restore(page).click();
  await expect(row).toBeVisible();
  await expect(row.locator('button:focus')).toHaveCount(1);
  await expect(restore(page)).toHaveCount(0);
});

test('the toolbar preference survives a reload while Find and touch navigation keep their own layout', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('./');
  await page.getByRole('button', { name: 'Toolbar options' }).click();
  await toolbarMenu(page).getByRole('menuitem', { name: 'Hide toolbar' }).click();
  await page.reload();
  await expect(restore(page)).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Find in document' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(restore(page)).toHaveCount(0);
  await expect(page.getByTestId('mobile-bottom-bar')).toBeVisible();
});

test('at 320 pixels mobile More opens the same menu by touch and the floating action restores commands', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await openPdf(page);
  const row = page.getByTestId('toolbar-band');
  const navigation = page.getByTestId('mobile-bottom-bar');
  await expect(row).toBeVisible();
  await navigation.getByRole('tab', { name: 'More' }).tap();
  await page.getByRole('button', { name: 'Toolbar options' }).tap();
  await expect(page.getByRole('dialog', { name: 'More Actions' }).getByRole('menu', { name: 'Toolbar options' })).toBeVisible();
  await toolbarMenu(page).getByRole('menuitem', { name: 'Hide toolbar' }).tap();
  await expect(row).toBeHidden();
  await expect(navigation.getByRole('tab', { name: 'Draw' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Find in document' })).toBeVisible();
  await expect(restore(page)).toBeInViewport();
  await restore(page).click();
  await expect(row).toBeVisible();
  await expect(restore(page)).toHaveCount(0);
});

test('hiding the ribbon leaves the Canvas Back to PDF action usable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 930 });
  await openPdf(page);
  const canvas = await openCanvasWorkspace(page);
  await page.getByRole('button', { name: 'Toolbar options' }).click();
  await toolbarMenu(page).getByRole('menuitem', { name: 'Hide toolbar' }).click();
  await expect(page.getByTestId('toolbar-band')).toBeHidden();
  await canvas.getByRole('button', { name: 'Back to PDF' }).click();
  await expect(page.getByRole('region', { name: 'Normal PDF', exact: true })).toBeVisible();
  await restore(page).click();
  await expect(page.getByTestId('toolbar-band')).toBeVisible();
});
test('Find results remain clickable at compact desktop widths with the toolbar shown or hidden', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 880 });
  await openPdf(page);
  await page.keyboard.press('Control+f');
  const find = page.getByRole('searchbox', { name: 'Find in document' });
  await find.fill('Toolbar');
  const resultsButton = page.getByRole('button', { name: 'Show search results' });
  const resultsQuery = page.getByRole('textbox', { name: 'Search results query' });
  await expect(page.getByTestId('topnav-search-match-badge')).toHaveText('1/1');
  await resultsButton.click();
  await expect(resultsQuery).toHaveValue('Toolbar');

  await page.getByRole('button', { name: 'Toolbar options' }).click();
  await toolbarMenu(page).getByRole('menuitem', { name: 'Hide toolbar' }).click();
  await expect(restore(page)).toBeVisible();
  await page.setViewportSize({ width: 768, height: 880 });
  await resultsButton.click({ trial: true });
  expect((await find.boundingBox())!.width).toBeGreaterThan(100);
  await restore(page).click();
  await resultsButton.click({ trial: true });
});
