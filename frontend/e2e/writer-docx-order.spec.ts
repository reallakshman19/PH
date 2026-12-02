import { test, expect, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const pages = (page: Page) => page.getByTestId('writer-blank-page-canvas');
const orderDialog = (page: Page) => page.getByRole('dialog', { name: 'DOCX reading order' });
async function setup(page: Page) {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
}
async function place(page: Page, index: number, text: string, at: { x: number; y: number }) {
  await button(page, 'Writer Box').click();
  await pages(page).nth(index).click({ position: at });
  const editor = page.getByLabel('Writer rich text inline editor');
  const placed = pages(page).nth(index).locator('[data-writer-v2-element-id]').last();
  if (!(await editor.isVisible())) await placed.dblclick({ position: { x: 18, y: 16 } });
  await expect(editor).toBeVisible();
  await editor.press('Control+A');
  await page.keyboard.insertText(text);
  await editor.press('Control+Enter');
  await expect(editor).toHaveCount(0);
}
async function download(page: Page, name: string) {
  const [out] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return readFile(await out.path());
}
async function orderOfMarkers(file: Buffer) {
  const zip = await JSZip.loadAsync(file);
  const xml = await zip.file('word/document.xml')!.async('string');
  return xml.replace(/<w:br\s+w:type="page"\s*\/>/g, 'NATIVE-BREAK').match(/ORDER-[ABC]|NATIVE-BREAK/g);
}

test('DOCX reading order and manual breaks persist without moving canvas objects', async ({ page, browser }, info) => {
  test.setTimeout(65000);
  await setup(page);
  await button(page, 'Blank Doc').click();
  await button(page, 'Create Writer document').click();
  await place(page, 0, 'ORDER-A', { x: 85, y: 130 });
  await place(page, 0, 'ORDER-B', { x: 90, y: 350 });
  const first = pages(page).first().locator('[data-writer-v2-element-id]');
  await expect(first).toHaveCount(2);
  const originalRects = await first.evaluateAll(items => items.map(el => [
    el.getAttribute('data-writer-v2-element-id'), (el as HTMLElement).style.left, (el as HTMLElement).style.top,
  ]));
  for (let i = 0; i < 3; i++) await page.getByTestId('writer-blank-document-add-page-button').click();
  await expect(pages(page)).toHaveCount(4);
  await place(page, 2, 'ORDER-C', { x: 95, y: 125 });

  await button(page, 'DOCX order').click();
  let dialog = orderDialog(page);
  const firstPage = dialog.getByRole('region', { name: 'DOCX source page 1' });
  await expect(firstPage.getByRole('listitem').first()).toContainText('ORDER-A');
  await firstPage.getByRole('button', { name: 'Move ORDER-B up' }).click();
  await expect(firstPage.getByRole('listitem').first()).toContainText('ORDER-B');
  await firstPage.getByRole('checkbox', { name: 'Start ORDER-A on a new Word page' }).check();
  await expect(dialog.getByRole('status')).toHaveText('DOCX settings saved.');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  expect(await first.evaluateAll(items => items.map(el => [
    el.getAttribute('data-writer-v2-element-id'), (el as HTMLElement).style.left, (el as HTMLElement).style.top,
  ]))).toEqual(originalRects);

  const word = await download(page, 'DOCX');
  const expected = ['ORDER-B','NATIVE-BREAK','ORDER-A','NATIVE-BREAK','NATIVE-BREAK','ORDER-C','NATIVE-BREAK'];
  expect(await orderOfMarkers(word)).toEqual(expected);
  await writeFile(info.outputPath('docx-reading-order.docx'), word);

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const project = await download(page, 'Save Writer Project');
  const fresh = await browser.newPage();
  try {
    await setup(fresh);
    await fresh.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name: 'reading-order.pdfhub.zip', mimeType: 'application/zip', buffer: project,
    });
    await expect(pages(fresh)).toHaveCount(4);
    await button(fresh, 'DOCX order').click();
    dialog = orderDialog(fresh);
    const restored = dialog.getByRole('region', { name: 'DOCX source page 1' });
    await expect(restored.getByRole('listitem').first()).toContainText('ORDER-B');
    await expect(restored.getByRole('checkbox', { name: 'Start ORDER-A on a new Word page' })).toBeChecked();
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    expect(await orderOfMarkers(await download(fresh, 'DOCX'))).toEqual(expected);
    await button(fresh, 'DOCX order').click();
    await restored.getByRole('button', { name: 'Restore automatic order' }).click();
    await expect(restored.getByRole('listitem').first()).toContainText('ORDER-A');
  } finally { await fresh.close(); }
});
