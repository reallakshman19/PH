import { editableCopyAction } from './fixtures/fileRecovery';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });

async function inspectPage(page: Page, physicalPage: number) {
  const navigator = page.getByRole('textbox', { name: /^Page \d+ of 8$/ });
  await navigator.fill(String(physicalPage));
  await navigator.press('Enter');
  await expect(navigator).toHaveAccessibleName(`Page ${physicalPage} of 8`);
  await page.getByTitle('PDF text', { exact: true }).click();
  return page.getByTestId('existing-text-span-select');
}

const scenarios = [
  { page: 6, editor: 'inline', text: 'describes how the quantum state of a physical system changes over time.',
    adjacent: 'Second Law: F = ma.' },
  { page: 8, editor: 'inspector', text: 'Column layouts are useful for', adjacent: 'Two-Column Text Layout' },
] as const;

for (const scenario of scenarios) {
  test(`sample page ${scenario.page} applies text edits without requiring Check and reopens the result`, async ({ page }) => {
    await stubNativeFilePickers(page);
    await page.goto('./');
    await page.getByRole('button', { name: 'Try Sample PDF', exact: true }).click();
    const select = await inspectPage(page, scenario.page);
    const source = select.locator('option').filter({ hasText: scenario.text.slice(0, 40) });
    await expect(source).toHaveCount(1);
    await expect(select.locator('option').filter({ hasText: scenario.adjacent })).not.toHaveCount(0);
    await select.selectOption((await source.getAttribute('value'))!);
    const replacement = scenario.text + 'gg';

    if (scenario.editor === 'inline') {
      await page.getByTitle('Edit text content', { exact: true }).click();
      const field = page.getByTestId('inline-existing-text-input');
      await expect(field).toHaveValue(scenario.text);
      await field.fill(replacement);
      await field.press('Enter');
      await expect(page.getByTestId('inline-existing-text-editor')).toHaveCount(0);
    } else {
      await page.getByTestId('existing-text-replacement-input').fill(replacement);
      await page.getByTestId('existing-text-apply-btn').click();
    }
    await expect(page.getByTitle('Undo', { exact: true })).toBeEnabled();
    await page.getByRole('tab', { name: 'File', exact: true }).click();
    const [saved] = await Promise.all([
      page.waitForEvent('download'),
      (await editableCopyAction(page)).click(),
    ]);
    const output = await readFile((await saved.path())!);
    const reopened = await page.context().newPage();
    await stubNativeFilePickers(reopened);
    await reopened.goto('./');
    const [chooser] = await Promise.all([
      reopened.waitForEvent('filechooser'), reopened.getByRole('button', { name: 'Browse Files', exact: true }).click(),
    ]);
    await chooser.setFiles({ name: 'edited-sample.pdf', mimeType: 'application/pdf', buffer: output });
    const after = await inspectPage(reopened, scenario.page);
    const edited = after.locator('option').filter({ hasText: scenario.text.slice(0, 40) });
    await expect(edited).toHaveCount(1);
    await after.selectOption((await edited.getAttribute('value'))!);
    await expect(reopened.getByTestId('existing-text-replacement-input')).toHaveValue(replacement);
    await expect(after.locator('option').filter({ hasText: scenario.adjacent })).not.toHaveCount(0);
  });
}


test('native font limitation keeps a durable, editable correction and does not remove the original', async ({ page, browser }) => {
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Try Sample PDF', exact: true }).click();
  const select = await inspectPage(page, 6);
  const sourceText = scenarios[0].text;
  const source = select.locator('option').filter({ hasText: sourceText.slice(0, 40) });
  await expect(source).toHaveCount(1);
  await select.selectOption((await source.getAttribute('value'))!);
  const draft = 'Correction retained: 漢字';
  await page.getByTestId('existing-text-replacement-input').fill(draft);
  await page.getByTestId('existing-text-apply-btn').click();
  await expect(page.getByText('Editable correction saved', { exact: true })).toBeVisible();
  await expect(page.getByText(/Original PDF text remains visible and searchable/)).toBeVisible();

  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  const overlay = page.locator('[data-writer-overlay-v2][data-page-number="6"]');
  const correction = overlay.getByText(draft, { exact: true });
  await expect(correction).toBeVisible();
  await page.getByTitle('Undo', { exact: true }).click();
  await expect(correction).toHaveCount(0);
  await page.getByTitle('Redo', { exact: true }).click();
  await expect(correction).toBeVisible();
  const [saved] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save Project', exact: true }).click(),
  ]);
  const project = await readFile((await saved.path())!);
  const zip = await JSZip.loadAsync(project);
  const elements = JSON.parse(await zip.file('writer-elements.json')!.async('string'));
  expect(elements).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'textCallout', pageIndex: 5, plainText: draft }),
  ]));
  const sourcePdf = Buffer.from(await zip.file('original.pdf')!.async('uint8array'));
  const reopened = await browser.newPage();
  try {
    await stubNativeFilePickers(reopened);
    await reopened.goto('./');
    const [chooser] = await Promise.all([
      reopened.waitForEvent('filechooser'), reopened.getByRole('button', { name: 'Browse Files', exact: true }).click(),
    ]);
    await chooser.setFiles({ name: 'unchanged-native-source.pdf', mimeType: 'application/pdf', buffer: sourcePdf });
    const after = await inspectPage(reopened, 6);
    await expect(after.locator('option').filter({ hasText: sourceText.slice(0, 40) })).toHaveCount(1);
    await reopened.getByRole('tab', { name: 'Write', exact: true }).click();
    await reopened.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name: 'correction.pdfhub.zip', mimeType: 'application/zip', buffer: project,
    });
    await expect(reopened.getByText('imported-writer-project.pdf', { exact: true })).toBeVisible();
    const navigator = reopened.getByRole('textbox', { name: /^Page \d+ of 8$/ });
    await navigator.fill('6');
    await navigator.press('Enter');
    await expect(navigator).toHaveAccessibleName('Page 6 of 8');
    const recovered = reopened.locator('[data-writer-overlay-v2][data-page-number="6"]');
    await expect(recovered.getByText(draft, { exact: true })).toBeVisible();
  } finally {
    await reopened.close();
  }
});
