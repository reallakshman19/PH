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
      page.getByRole('button', { name: 'Download editable copy', exact: true }).click(),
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
