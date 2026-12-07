import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const writer = (page: Page) => page.getByRole('group', { name: 'Writer Box', exact: true });
const options = (page: Page) => writer(page).getByRole('button', { name: 'Writer Box options' });
const panel = (page: Page) => page.getByRole('dialog', { name: 'Style & Fit', exact: true });
const style = (page: Page) => page.getByRole('button', { name: 'Style & Fit', exact: true });
const starter = (page: Page) => page.getByRole('dialog', { name: 'Writer Box options' });
const activeEditor = (page: Page) => page.getByLabel('Writer rich text inline editor');
const boxes = (page: Page) => page.locator('[data-writer-v2-element-id]');

test('PDF Writer Box creates, edits and finishes without injecting a table; the explicit starter is separate', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]).drawText('Original PDF content', { x: 30, y: 50 });
  const bytes = Buffer.from(await pdf.save());
  const file = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files' }).click();
  await (await file).setFiles({ name: 'writer-box.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await expect(writer(page)).toHaveCount(1);
  await expect(writer(page).getByRole('button', { name: 'Style & Fit', exact: true })).toHaveCount(0);
  await style(page).click();
  await expect(panel(page).getByText(/Select a Writer box/)).toBeVisible();
  await expect(boxes(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(style(page)).toBeFocused();

  await writer(page).getByRole('button', { name: 'New Writer Box' }).click();
  const editor = activeEditor(page);
  await expect(editor).toBeVisible();
  await editor.pressSequentially('Original writer text');
  await style(page).click();
  await expect(panel(page).getByLabel('Writer box style preset')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(editor).toContainText('Original writer text');
  await writer(page).getByRole('button', { name: 'Finish Editing' }).click();
  await expect(editor).toBeHidden();
  await expect(boxes(page)).toHaveCount(1);
  const original = boxes(page).filter({ hasText: 'Original writer text' });
  await expect(original).toHaveCount(1);
  await writer(page).getByRole('button', { name: 'Edit selected box' }).click();
  await expect(editor).toContainText('Original writer text');
  await expect(editor.locator('table')).toHaveCount(0);
  await writer(page).getByRole('button', { name: 'Finish Editing' }).click();
  await expect(editor).toBeHidden();

  await style(page).click();
  await panel(page).getByLabel('Writer box style preset').selectOption('warningBox');
  await expect(panel(page).getByLabel('Writer box border width')).toHaveValue('2');
  await expect(editor).toBeHidden();
  const beforeFit = (await original.boundingBox())!.height;
  await panel(page).getByRole('button', { name: 'Fit content height' }).click();
  await expect.poll(async () => Math.abs((await original.boundingBox())!.height - beforeFit)).toBeGreaterThan(2);
  await page.keyboard.press('Escape');
  await writer(page).getByRole('button', { name: 'Edit selected box' }).click();
  await editor.press('End');
  await editor.pressSequentially(' updated');
  await options(page).click();
  await expect(starter(page).getByLabel('Writer box style preset')).toHaveCount(0);
  await starter(page).getByRole('button', { name: 'New starter box with table' }).click();
  await expect(editor.getByRole('heading', { name: 'Document Heading' })).toBeVisible();
  await expect(editor.locator('table tr')).toHaveCount(3);
  await expect(editor.locator('table tr').first().locator('th,td')).toHaveCount(3);
  await writer(page).getByRole('button', { name: 'Finish Editing' }).click();
  await expect(editor).toBeHidden();
  await expect(boxes(page)).toHaveCount(2);
  await expect(original).toContainText('Original writer text updated');
  await expect(original.locator('table')).toHaveCount(0);
});

test('blank Writer retains text and box styling through a saved project', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByRole('button', { name: 'Blank Doc', exact: true }).click();
  await page.getByRole('button', { name: 'Create Writer document' }).click();

  await writer(page).getByRole('button', { name: 'New Writer Box' }).click();
  await activeEditor(page).pressSequentially('Persist this text');
  await writer(page).getByRole('button', { name: 'Finish Editing' }).click();
  await expect(activeEditor(page)).toBeHidden();
  const initialHeight = (await boxes(page).first().boundingBox())!.height;
  await style(page).click();
  await panel(page).getByLabel('Writer box style preset').selectOption('warningBox');
  await expect(panel(page).getByLabel('Writer box border width')).toHaveValue('2');
  await panel(page).getByRole('button', { name: 'Fit content height' }).click();
  await expect.poll(async () => Math.abs((await boxes(page).first().boundingBox())!.height - initialHeight)).toBeGreaterThan(2);
  await panel(page).getByRole('button', { name: 'Close', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save Project', exact: true }).click();
  const project = await download;
  const bytes = await readFile(await project.path());
  await page.reload();
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByLabel('Import editable Writer project or PDF').setInputFiles({
    name: project.suggestedFilename(), mimeType: 'application/zip', buffer: bytes,
  });
  await expect(boxes(page)).toHaveCount(1);
  await expect(boxes(page).first()).toContainText('Persist this text');
  await boxes(page).first().click({ position: { x: 20, y: 15 } });
  await style(page).click();
  await expect(panel(page).getByLabel('Writer box border width')).toHaveValue('2');
});

test.describe('narrow touch layout', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  test('options stay inside the viewport and dismiss via touch', async ({ page }) => {
    await page.goto('./');
    await page.getByRole('button', { name: 'New Blank Document', exact: true }).tap();
    const chooser = page.getByRole('dialog', { name: 'New Blank Document' });
    await chooser.getByRole('tab', { name: 'Writer', exact: true }).tap();
    await chooser.getByRole('button', { name: 'Create Writer document' }).tap();
    await options(page).tap();
    await expect(starter(page).getByRole('button', { name: 'New starter box with table' })).toBeInViewport();
    await style(page).tap();
    await expect(starter(page)).toBeHidden();
    await expect(panel(page)).toBeVisible();
    await expect(panel(page)).toBeInViewport({ ratio: 1 });
    await expect(panel(page).getByText(/Select a Writer box/)).toBeInViewport();
    await panel(page).getByRole('button', { name: 'Close', exact: true }).tap();
    await expect(panel(page)).toBeHidden();
  });
});
