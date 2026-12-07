import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { editableCopyAction } from './fixtures/fileRecovery';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function open(page: Page, bytes: Uint8Array, name = 'crop-fixture.pdf') {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click()]);
  await chooser.setFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await page.getByRole('button', { name: 'Pages', exact: true }).click();
}
async function panel(page: Page) {
  await page.getByRole('button', { name: 'Page actions', exact: true }).click();
  await page.getByRole('group', { name: 'Page actions' }).getByRole('button', { name: 'Crop pages', exact: true }).click();
  return page.getByRole('dialog', { name: 'Crop pages' });
}
async function save(page: Page) {
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), (await editableCopyAction(page)).click()]);
  return readFile(await download.path());
}

test('native crop from Page actions survives undo, redo, save, fresh reopen and reset', async ({ page, browser }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([320, 420]);
  sheet.setMediaBox(-20, -25, 320, 420);
  sheet.setCropBox(20, 30, 220, 320);
  sheet.setRotation(degrees(90));
  sheet.drawText('Keep native content', { x: 70, y: 160, size: 16 });
  pdf.addPage([287, 377]).drawText('Other page');
  await open(page, await pdf.save());
  const tool = await panel(page);
  await expect(tool.getByText(/Visible area: 320.0/)).toBeVisible();
  await tool.getByRole('button', { name: 'Collapse crop panel' }).click();
  await expect(tool.getByRole('button', { name: 'Apply crop' })).toHaveCount(0);
  await tool.getByRole('button', { name: 'Expand crop panel' }).click();
  await tool.getByLabel('Top', { exact: true }).fill('12');
  await tool.getByLabel('Right', { exact: true }).fill('21');
  await tool.getByLabel('Bottom', { exact: true }).fill('9');
  await tool.getByLabel('Left', { exact: true }).fill('17');
  await expect(tool.getByText(/Visible area: 282.0 × 199.0 pt/)).toBeVisible();
  await tool.getByRole('button', { name: 'Apply crop' }).click();
  await expect(page.getByText('Crop Margins Complete', { exact: true })).toBeVisible();
  await page.getByTitle('Undo', { exact: true }).click();
  await page.getByTitle('Redo', { exact: true }).click();
  const cropped = await save(page);
  const output = await PDFDocument.load(cropped);
  expect(output.getPage(0).getCropBox()).toEqual({ x: 32, y: 47, width: 199, height: 282 });
  expect(output.getPage(0).getMediaBox()).toEqual(sheet.getMediaBox());
  expect(output.getPage(1).getCropBox()).toEqual(pdf.getPage(1).getCropBox());
  const fresh = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await open(fresh, cropped, 'saved-crop.pdf');
    const freshTool = await panel(fresh);
    await freshTool.getByLabel('Method').selectOption('reset');
    await freshTool.getByRole('button', { name: 'Reset crop', exact: true }).click();
    await expect(fresh.getByText('Crop Margins Complete', { exact: true })).toBeVisible();
    const restored = await PDFDocument.load(await save(fresh));
    expect(restored.getPage(0).getCropBox()).toEqual(sheet.getCropBox());
  } finally {
    await fresh.close();
  }
});

test('resize the sheet at 100% from Pages and preserve source form coordinates', async ({ page }) => {
  const source = await PDFDocument.create();
  const sheet = source.addPage([340, 430]);
  sheet.setMediaBox(-20, -25, 340, 430);
  sheet.setCropBox(20, 30, 220, 320);
  sheet.setRotation(degrees(90));
  const field = source.getForm().createTextField('Ref');
  field.addToPage(sheet, { x: 70, y: 150, width: 65, height: 18 });
  field.setText('R-41');
  const originalWidget = field.acroField.getWidgets()[0].getRectangle();
  source.addPage([270, 370]);
  await open(page, await source.save(), 'resize.pdf');
  await page.getByRole('button', { name: 'Page actions', exact: true }).click();
  await page.getByRole('group', { name: 'Page actions' }).getByRole('button', { name: 'Resize pages', exact: true }).click();
  const tool = page.getByRole('dialog', { name: 'Resize pages' });
  await tool.getByTestId('preset-Custom').click();
  await tool.getByTestId('custom-width-input').fill('400');
  await tool.getByTestId('custom-height-input').fill('180');
  await expect(tool.getByText(/400.0 × 180.0 pt · 100.0% scale/)).toBeVisible();
  await expect(tool.getByText('A smaller sheet may hide content at the edges.')).toBeVisible();
  await tool.getByRole('button', { name: 'Apply resize', exact: true }).click();
  await expect(page.getByText('Page Size Updated', { exact: true })).toBeVisible();
  const resized = await PDFDocument.load(await save(page));
  expect(resized.getPage(0).getMediaBox()).toEqual({ x: 40, y: -10, width: 180, height: 400 });
  expect(resized.getPage(0).getCropBox()).toEqual(resized.getPage(0).getMediaBox());
  expect(resized.getPage(0).getRotation()).toEqual(sheet.getRotation());
  expect(resized.getPage(1).getMediaBox()).toEqual(source.getPage(1).getMediaBox());
  const restoredField = resized.getForm().getTextField('Ref');
  expect(restoredField.getText()).toBe('R-41');
  expect(restoredField.acroField.getWidgets()[0].getRectangle()).toEqual(originalWidget);
});

test('crop keeps Writer box anchored to original PDF marks', async ({ page }) => {
  const source = await PDFDocument.create();
  source.addPage([612, 792]).drawText('PDF source mark', { x: 40, y: 730 });
  await open(page, await source.save(), 'writer-crop.pdf');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  const writer = page.getByRole('group', { name: 'Writer Box', exact: true });
  await writer.getByRole('button', { name: 'New Writer Box' }).click();
  const editor = page.getByLabel('Writer rich text inline editor');
  await editor.pressSequentially('Writer stays aligned');
  await writer.getByRole('button', { name: 'Finish Editing' }).click();
  const box = page.locator('[data-writer-v2-element-id]').filter({ hasText: 'Writer stays aligned' });
  await expect(box).toHaveCount(1);
  const position = () => box.evaluate(node => {
    const surface = node.closest('[data-page]')!.querySelector('canvas')!.getBoundingClientRect();
    const overlay = node.getBoundingClientRect();
    return { x: overlay.x - surface.x, y: overlay.y - surface.y, width: surface.width };
  });
  const before = await position();
  const tool = await panel(page);
  await tool.getByLabel('Top', { exact: true }).fill('18');
  await tool.getByLabel('Bottom', { exact: true }).fill('5');
  await tool.getByLabel('Left', { exact: true }).fill('12');
  await tool.getByRole('button', { name: 'Apply crop' }).click();
  await expect(page.getByText('Crop Margins Complete', { exact: true })).toBeVisible();
  await expect.poll(async () => {
    const after = await position();
    return Math.round((before.y * 612 / before.width) - (after.y * 600 / after.width));
  }).toBe(18);
  const after = await position();
  expect(Math.round((before.x * 612 / before.width) - (after.x * 600 / after.width))).toBe(12);
  await page.getByTitle('Undo', { exact: true }).click();
  await expect(box).toBeVisible();
  await page.getByTitle('Redo', { exact: true }).click();
  await expect(box).toBeVisible();
});

test('fit a rotated sheet proportionally and save exact native paper and widget geometry', async ({ page }) => {
  const source = await PDFDocument.create();
  const sheet = source.addPage([340, 440]);
  sheet.setCropBox(20, 30, 220, 320);
  sheet.setRotation(degrees(90));
  sheet.node.set(PDFName.of('VP'), source.context.obj([{ Type: 'Viewport', BBox: [40, 80, 160, 200], Measure: { Type: 'Measure', Subtype: 'RL', R: PDFString.of('1 in = 10 ft') } }]));
  sheet.drawText('Native fit source', { x: 50, y: 180 });
  const field = source.getForm().createTextField('Fit Ref');
  field.addToPage(sheet, { x: 70, y: 150, width: 65, height: 18 });
  field.setText('Fit-09');
  const originalWidget = field.acroField.getWidgets()[0].getRectangle();
  source.addPage([270, 370]);
  await open(page, await source.save(), 'fit.pdf');
  await page.getByRole('button', { name: 'Page actions', exact: true }).click();
  await page.getByRole('group', { name: 'Page actions' }).getByRole('button', { name: 'Resize pages', exact: true }).click();
  const tool = page.getByRole('dialog', { name: 'Resize pages' });
  await tool.getByTestId('preset-Custom').click();
  await tool.getByTestId('custom-width-input').fill('200');
  await tool.getByTestId('custom-height-input').fill('110');
  await tool.getByTestId('strategy-fit').click();
  await expect(tool.getByText(/200.0 × 110.0 pt · 50.0% scale/)).toBeVisible();
  await tool.getByRole('button', { name: 'Apply resize', exact: true }).click();
  await expect(page.getByText('Page Size Updated', { exact: true })).toBeVisible();
  await expect(page.getByText(/Recheck embedded PDF measurement calibration on page\(s\) 1/)).toBeVisible();
  const fitted = await PDFDocument.load(await save(page));
  const viewport = fitted.getPage(0).node.lookup(PDFName.of('VP'), PDFArray).lookup(0, PDFDict);
  expect(viewport.lookup(PDFName.of('BBox'), PDFArray).asRectangle()).toEqual({ x: 40, y: 80, width: 120, height: 120 });
  expect(fitted.getPage(0).getMediaBox()).toEqual({ x: 10, y: -5, width: 110, height: 200 });
  expect(fitted.getPage(0).getCropBox()).toEqual(fitted.getPage(0).getMediaBox());
  expect(fitted.getPage(1).getCropBox()).toEqual(source.getPage(1).getCropBox());
  const outputField = fitted.getForm().getTextField('Fit Ref');
  expect(outputField.getText()).toBe('Fit-09');
  const reduced = outputField.acroField.getWidgets()[0].getRectangle();
  expect(reduced).toEqual({ x: originalWidget.x / 2, y: originalWidget.y / 2, width: originalWidget.width / 2, height: originalWidget.height / 2 });
});
