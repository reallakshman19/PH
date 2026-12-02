import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

async function setup(page: Page) {
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
}

const boxFor = (page: Page) => page.locator('[data-writer-v2-element-id]').first();
const editFor = (page: Page) => page.getByLabel('Writer rich text inline editor');

async function activatePlacedBox(page: Page) {
  const box = boxFor(page);
  await expect(box).toBeVisible();
  if (!(await editFor(page).isVisible())) await box.dblclick({ position: { x: 20, y: 15 } });
  await expect(editFor(page)).toBeVisible();
}

async function replaceEditorText(page: Page, text: string) {
  const edit = editFor(page);
  await edit.focus();
  await edit.press('Control+A');
  await page.keyboard.insertText(text);
  await expect(edit).toContainText(text.split(' ').at(-1)!);
}

test('standalone Writer grows live, saves the expanded box, and preserves all overflow in the project', async ({ page }) => {
  await setup(page);
  await page.getByRole('button', { name: 'Blank Doc', exact: true }).click();
  await page.getByRole('button', { name: 'Create Writer document', exact: true }).click();
  await page.getByRole('button', { name: 'Writer Box', exact: true }).click();
  const canvas = page.getByTestId('writer-blank-page-canvas').first();
  await canvas.click({ position: { x: 122, y: 170 } });
  await activatePlacedBox(page);
  const box = boxFor(page);
  const initial = (await box.boundingBox())!;
  await replaceEditorText(page, 'Paragraph with enough text to require several lines. '.repeat(15) + 'GROWN-TEXT-END');
  await expect.poll(async () => (await box.boundingBox())!.height).toBeGreaterThan(initial.height + 35);
  const expanded = (await box.boundingBox())!;
  expect(expanded.y).toBeCloseTo(initial.y, 0);
  expect(expanded.width).toBeCloseTo(initial.width, 0);
  await editFor(page).press('Control+Enter');
  await expect(editFor(page)).toHaveCount(0);
  expect((await box.boundingBox())!.height).toBeCloseTo(expanded.height, 0);

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [flatten] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export flattened PDF', exact: true }).click()]);
  const flattened = await getDocument({ data: new Uint8Array(await readFile(await flatten.path())) }).promise;
  try {
    const tokens = (await (await flattened.getPage(1)).getTextContent()).items.flatMap(item => 'str' in item ? [item.str] : []);
    expect(tokens.join(' ')).toContain('GROWN-TEXT-END');
  } finally { await flattened.destroy(); }

  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await activatePlacedBox(page);
  await replaceEditorText(page, 'Paragraph reaching beyond the paper boundary. '.repeat(180) + 'ALL-OVERFLOW-KEPT');
  await expect(box).toHaveAttribute('data-writer-content-overflow', 'true');
  const overlap = await box.boundingBox();
  const pageBounds = await canvas.boundingBox();
  expect(overlap!.y + overlap!.height).toBeLessThanOrEqual(pageBounds!.y + pageBounds!.height + 1);
  await expect(box.getByText(/scroll to see all text/)).toBeVisible();
  await editFor(page).press('Control+Enter');
  await expect(editFor(page)).toHaveCount(0);
  await expect(page.getByTestId('writer-blank-page-canvas')).toHaveCount(1);
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Export flattened PDF', exact: true }).click();
  await expect(page.getByText(/does not fit in its box/)).toBeVisible();
  const [project] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save Writer Project', exact: true }).click()]);
  const data = await JSZip.loadAsync(await readFile(await project.path()));
  const elements = JSON.parse(await data.file('writer-elements.json')!.async('string'));
  expect(elements[0].plainText).toContain('ALL-OVERFLOW-KEPT');
});

test('a Writer box on an existing PDF grows without adding a page', async ({ page }) => {
  await setup(page);
  const source = await PDFDocument.create();
  source.addPage([595.28, 841.89]).drawText('A4 control');
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await picker).setFiles({ name: 'note.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await source.save()) });
  const canvas = page.locator('[data-page="1"] canvas').first();
  await expect(canvas).toBeVisible();
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByRole('button', { name: 'Writer Box', exact: true }).click();
  await activatePlacedBox(page);
  const before = (await boxFor(page).boundingBox())!;
  await replaceEditorText(page, 'A longer note that wraps naturally across many lines. '.repeat(15) + 'PDF-BOX-END');
  await expect.poll(async () => (await boxFor(page).boundingBox())!.height).toBeGreaterThan(before.height + 25);
  await editFor(page).press('Control+Enter');
  await expect(editFor(page)).toHaveCount(0);
  await expect(page.locator('[data-page="2"]')).toHaveCount(0);
});

test('a standalone Writer note expands as its content wraps', async ({ page }) => {
  await setup(page);
  await page.getByRole('button', { name: 'Blank Doc', exact: true }).click();
  await page.getByRole('button', { name: 'Create Writer document', exact: true }).click();
  await page.getByRole('button', { name: 'Note', exact: true }).click();
  await page.getByTestId('writer-blank-page-canvas').first().click({ position: { x: 122, y: 170 } });
  await activatePlacedBox(page);
  const before = (await boxFor(page).boundingBox())!;
  await replaceEditorText(page, 'A note expands as more lines are added. '.repeat(10) + 'NOTE-END');
  await expect.poll(async () => (await boxFor(page).boundingBox())!.height).toBeGreaterThan(before.height + 25);
  await editFor(page).press('Control+Enter');
  await expect(editFor(page)).toHaveCount(0);
  const expanded = (await boxFor(page).boundingBox())!;
  expect(expanded.height).toBeGreaterThan(before.height + 25);
  expect(expanded.y).toBeCloseTo(before.y, 0);
});
