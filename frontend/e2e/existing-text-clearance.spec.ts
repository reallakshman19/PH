import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import manifest from '../../validation/existing-text/fixtures/manifest.json' with { type: 'json' };
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 1050 }, serviceWorkers: 'block' });

const fixtureRoot = path.resolve('../validation/existing-text/fixtures');
const verifier = path.resolve('../validation/existing-text/verify.py');
const target = manifest.target;

async function selectRow(page: Page, file: string, text: string) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files', exact: true }).click(),
  ]);
  await chooser.setFiles(file);
  await page.getByRole('button', { name: new RegExp(`^Page ${target.pageIndex + 1}\\b`) }).click();
  await page.getByTitle('PDF text', { exact: true }).click();
  const select = page.getByTestId('existing-text-span-select');
  const option = select.locator('option').filter({ hasText: `${text} —` });
  await expect(option).toHaveCount(1);
  const value = await option.getAttribute('value');
  if (!value) throw new Error('Selected row has no stable option value');
  await select.selectOption(value);
  return select;
}

async function savePdf(page: Page, file: string) {
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  await download.saveAs(file);
}

async function readJournal(page: Page, fileName: string) {
  return page.evaluate(async (name) => {
    const databaseName = 'pdf-hub-history-journal-browser-history-journal-v1';
    if (!(await indexedDB.databases()).some((database) => database.name === databaseName)) return null;
    const open = indexedDB.open(databaseName);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      const get = database.transaction('manifests', 'readonly').objectStore('manifests').getAll();
      const manifests = await new Promise<Array<{
        fileName: string;
        activeRevisionId: string;
        activeTransactionId: string | null;
        entries: Array<{ transactionId: string }>;
      }>>((resolve, reject) => {
        get.onsuccess = () => resolve(get.result);
        get.onerror = () => reject(get.error);
      });
      const row = manifests.find((manifest) => manifest.fileName === name);
      return row ? {
        revision: row.activeRevisionId,
        transaction: row.activeTransactionId,
        entries: row.entries.map((entry) => entry.transactionId),
      } : null;
    } finally {
      database.close();
    }
  }, fileName);
}

async function verifySavedPdf(
  caseId: string, file: string, testInfo: TestInfo, operation?: 'edit' | 'move' | 'blocked-move',
) {
  // The frontend release workflow installs the independent PDF tools. Other
  // browser-only workflows still exercise the same normal edit and save path.
  if (process.env.PDF_HUB_VERIFY_EXISTING_TEXT !== '1') return;
  const result = spawnSync('python3', [
    verifier, '--case', caseId, '--actual', file, ...(operation ? ['--operation', operation] : []),
  ], {
    encoding: 'utf8', timeout: 30_000, maxBuffer: 1_048_576,
  });
  await testInfo.attach('saved-pdf-verification.json', { body: result.stdout ?? '', contentType: 'application/json' });
  expect(result.status, result.stderr || result.error?.message || result.stdout).toBe(0);
}

for (const fixture of manifest.cases) {
  for (const editor of ['inline', 'inspector', 'widen'] as const) {
    test(`${fixture.id} ${editor} ${fixture.outcome}s the wider label`, async ({ page }, testInfo) => {
      test.setTimeout(60_000);
      const input = path.join(fixtureRoot, fixture.input.file);
      expect(createHash('sha256').update(await readFile(input)).digest('hex')).toBe(fixture.input.sha256);
      await selectRow(page, input, target.sourceText);
      const journal = () => readJournal(page, fixture.input.file);
      await expect.poll(journal).toMatchObject({ entries: [], transaction: null, revision: `sha256:${fixture.input.sha256}` });
      const before = await journal();
      const undo = page.getByTitle('Undo', { exact: true });
      const apply = page.getByTestId('existing-text-replace-btn');
      const accepts = fixture.outcome === 'accept';

      if (editor === 'inspector') {
        const field = page.getByTestId('existing-text-replacement-input');
        const check = page.getByTestId('existing-text-check-btn');
        // An approved shorter draft must never authorize the new, wider draft.
        await field.fill('TAG');
        await check.click();
        await expect(apply).toBeVisible();
        await field.fill(target.replacementText);
        await expect(apply).toHaveCount(0);
        await check.click();
        if (accepts) {
          await expect(apply).toBeVisible();
          await apply.click();
          await expect(page.getByText('Existing PDF text replaced', { exact: true })).toBeVisible();
        } else {
          await expect(page.getByTestId('existing-text-inspector')).toContainText(/limits the available space to 26\.50 pt/);
          await expect(apply).toHaveCount(0);
          await expect(page.getByTestId('existing-text-reconstruct-btn')).toHaveCount(0);
        }
      } else {
        await page.getByTitle(editor === 'widen' ? 'Widen text' : 'Edit text content', { exact: true }).click();
        const field = page.getByTestId('inline-existing-text-input');
        const badge = page.getByTestId('inline-existing-text-badge');
        await field.fill('TAG');
        if (editor === 'widen') {
          await expect(badge).toContainText('Enter text wider than the current line.');
          await field.press('Enter');
          await expect(field).toHaveValue('TAG');
          await expect(undo).toBeDisabled();
        } else {
          await expect(badge).toContainText('Fits (');
        }
        await field.fill(target.replacementText);
        if (accepts) {
          await expect(badge).toContainText(editor === 'widen' ? 'Widening fits (' : 'Fits (');
          await expect(badge).not.toContainText('tighter letter spacing');
          await field.press('Enter');
          await expect(page.getByText('Text replaced natively', { exact: true })).toBeVisible();
        } else {
          await expect(badge).toContainText(/limits the available space to 26\.50 pt/);
          await field.press('Enter');
          await expect(field).toHaveValue(target.replacementText);
          await field.press('Escape');
        }
      }

      if (accepts) await expect(undo).toBeEnabled();
      else await expect(undo).toBeDisabled();
      const saved = testInfo.outputPath('saved.pdf');
      await savePdf(page, saved);
      if (!accepts) {
        expect(await journal()).toEqual(before);
      }

      await verifySavedPdf(fixture.id, saved, testInfo);
      const reopened = await page.context().newPage();
      await selectRow(reopened, saved, accepts ? target.replacementText : target.sourceText);
      await reopened.close();
    });
  }
}

// Also test non-widening Edit and Move against the same clipped engineering
// table, outside the private owner drawing. Move uses a genuine pointer drag.
for (const operation of ['edit', 'move', 'blocked-move'] as const) {
  const fixture = manifest.cases[0];
  test(`TXT-01 native ${operation}: protect adjacent text and clipped drawing through Save/reopen`, async ({ page }, info) => {
    test.setTimeout(60_000);
    const input = path.join(fixtureRoot, fixture.input.file);
    expect(createHash('sha256').update(await readFile(input)).digest('hex')).toBe(fixture.input.sha256);
    await selectRow(page, input, target.sourceText);
    const surface = page.locator(`[data-page="${target.pageIndex + 1}"]`);
    const journal = () => readJournal(page, fixture.input.file);
    const refuses = operation === 'blocked-move';
    if (refuses) await expect.poll(journal).toMatchObject({
      entries: [], transaction: null, revision: `sha256:${fixture.input.sha256}`,
    });
    const before = refuses ? await journal() : null;
    if (operation === 'edit') {
      await page.getByTitle('Edit text content', { exact: true }).click();
      const field = page.getByTestId('inline-existing-text-input');
      await field.fill('TAG');
      await expect(page.getByTestId('inline-existing-text-badge')).toContainText('Fits (');
      await field.press('Enter');
      await expect(page.getByText('Text replaced natively', { exact: true })).toBeVisible();
    } else {
      const frame = surface.getByTestId('frame-drag-body');
      await expect(frame).toBeVisible();
      await expect(frame.locator('.animate-spin')).toHaveCount(0);
      const box = await frame.boundingBox();
      const pageBox = await surface.boundingBox();
      if (!box || !pageBox) throw new Error('Native selected text frame geometry is missing');
      const pixels = (refuses ? -42 : 12) * pageBox.width / 612;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + pixels, box.y + box.height / 2, { steps: 9 });
      await page.mouse.up();
      if (refuses) {
        await expect(page.getByText(/cross its PDF clip boundary/)).toBeVisible();
        expect(await journal()).toEqual(before);
      } else {
        await expect(page.getByText('Text frame moved', { exact: true })).toBeVisible();
      }
    }
    const undo = page.getByTitle('Undo', { exact: true });
    if (refuses) await expect(undo).toBeDisabled();
    else await expect(undo).toBeEnabled();
    const saved = info.outputPath('saved.pdf');
    await savePdf(page, saved);
    await verifySavedPdf(fixture.id, saved, info, operation);
    const reopened = await page.context().newPage();
    await selectRow(reopened, saved, operation === 'edit' ? 'TAG' : target.sourceText);
    await reopened.close();
  });
}

test('Pan does not steal pointer focus or Enter from the native text editor', async ({ page }, testInfo) => {
  const fixture = manifest.cases.find(item => item.outcome === 'accept')!;
  await selectRow(page, path.join(fixtureRoot, fixture.input.file), target.sourceText);
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await page.getByRole('button', { name: 'Pan', exact: true }).click();

  await page.getByTitle('Edit text content', { exact: true }).click();
  const field = page.getByTestId('inline-existing-text-input');
  await field.fill(target.replacementText);
  const badge = page.getByTestId('inline-existing-text-badge');
  await expect(badge.getByRole('button', { name: 'Apply (Enter)' })).toBeEnabled();
  await field.click();
  await expect(field).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(field).toHaveCount(0);
  await expect(page.getByText('Text replaced natively', { exact: true })).toBeVisible();
  const output = testInfo.outputPath('pan-native-edit.pdf');
  await savePdf(page, output);
  await verifySavedPdf(fixture.id, output, testInfo, 'edit');
});
