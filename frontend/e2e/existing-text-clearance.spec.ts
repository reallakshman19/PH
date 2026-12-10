import JSZip from 'jszip';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument, PDFArray, PDFRawStream, PDFName, decodePDFRawStream } from 'pdf-lib';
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

async function readSavedText(bytes: Uint8Array) {
  const pdf = await getDocument({ data: Uint8Array.from(bytes) }).promise;
  try {
    const { items } = await (await pdf.getPage(target.pageIndex + 1)).getTextContent();
    return items.flatMap(item => 'str' in item && item.str.trim() ? [{ text: item.str, transform: item.transform }] : []);
  } finally { await pdf.destroy(); }
}

async function assertPaintUnaffected(input: Uint8Array, saved: Uint8Array) {
  const before = await PDFDocument.load(input);
  const after = await PDFDocument.load(saved);
  expect(after.getPageCount()).toBe(before.getPageCount());
  const streams = (doc: PDFDocument) => doc.getPage(target.pageIndex).node
    .lookup(PDFName.of('Contents'), PDFArray).asArray().map(ref => {
      const stream = doc.context.lookup(ref, PDFRawStream);
      return new TextDecoder().decode(decodePDFRawStream(stream).decode());
    });
  const original = streams(before);
  const rewritten = streams(after);
  expect(rewritten.slice(0, target.streamIndex)).toEqual(original.slice(0, target.streamIndex));
  expect(rewritten.join('')).toContain('86.5 598 10 13 re f*');
  const oldText = await readSavedText(input);
  const newText = await readSavedText(saved);
  expect(newText.filter(item => item.text.startsWith('KEEP'))).toEqual(oldText.filter(item => item.text.startsWith('KEEP')));
  expect(newText.filter(item => !item.text.startsWith('KEEP')).map(item => item.text).join('')).toBe(target.replacementText);
}

for (const fixture of manifest.cases) {
  for (const editor of ['inline', 'inspector', 'widen'] as const) {
    test(`${fixture.id} ${editor}: Apply preserves the drawing and edits the selected label`, async ({ page }, testInfo) => {
      test.setTimeout(60_000);
      const input = path.join(fixtureRoot, fixture.input.file);
      const sourceBytes = await readFile(input);
      expect(createHash('sha256').update(sourceBytes).digest('hex')).toBe(fixture.input.sha256);
      await selectRow(page, input, target.sourceText);
      const journal = () => readJournal(page, fixture.input.file);
      await expect.poll(journal).toMatchObject({ entries: [], transaction: null, revision: `sha256:${fixture.input.sha256}` });
      const undo = page.getByTitle('Undo', { exact: true });
      const clear = fixture.outcome === 'accept';

      if (editor === 'inspector') {
        const field = page.getByTestId('existing-text-replacement-input');
        const apply = page.getByTestId('existing-text-apply-btn');
        await field.fill('TAG');
        await page.getByTestId('existing-text-check-btn').click();
        await expect(page.getByText('Native replacement available', { exact: true })).toBeVisible();
        await field.fill(target.replacementText);
        await expect(apply).toBeEnabled();
        await apply.click();
        await expect(page.getByText('Existing text updated', { exact: true })).toBeVisible();
      } else {
        await page.getByTitle(editor === 'widen' ? 'Widen text' : 'Edit text content', { exact: true }).click();
        const field = page.getByTestId('inline-existing-text-input');
        if (editor === 'widen') {
          await field.fill('TAG');
          await expect(page.getByTestId('inline-existing-text-badge')).toContainText('Enter text wider than the current line.');
          await field.press('Enter');
          await expect(field).toHaveValue('TAG');
          await expect(undo).toBeDisabled();
        }
        await field.fill(target.replacementText);
        await field.press('Enter');
        await expect(page.getByText('Text replaced natively', { exact: true })).toBeVisible();
      }
      await expect(undo).toBeEnabled();
      const saved = testInfo.outputPath('saved.pdf');
      await savePdf(page, saved);
      if (clear) await verifySavedPdf(fixture.id, saved, testInfo);
      else await assertPaintUnaffected(sourceBytes, await readFile(saved));
      const reopened = await page.context().newPage();
      if (clear) {
        const select = await selectRow(reopened, saved, target.replacementText);
        await expect(select.locator('option').filter({ hasText: target.sourceText + ' —' })).toHaveCount(0);
      } else {
        // PDF.js exposes the preserved source run and the substitute glyph
        // as separate selectable spans. They must still form one saved label.
        const select = await selectRow(reopened, saved, 'KEEP ROW ABOVE');
        const options = await select.locator('option').allTextContents();
        const label = options.filter(option => option.includes(' —') && !option.includes('KEEP ROW'))
          .map(option => option.split(' —')[0]).join('');
        expect(label).toBe(target.replacementText);
      }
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
      await expect.poll(()=>frame.evaluate(el=>{
        const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return hit===el;
      })).toBe(true);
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
  await verifySavedPdf(fixture.id, output, testInfo);
});

test('unsafe native Move offers an editable copy and does not remove the original', async ({ page }) => {
  const fixture = manifest.cases[0];
  const input = path.join(fixtureRoot, fixture.input.file);
  await selectRow(page, input, target.sourceText);
  const surface = page.locator(`[data-page="${target.pageIndex + 1}"]`);
  const frame = surface.getByTestId('frame-drag-body');
  await expect(frame).toBeVisible();
  await expect(frame.locator('.animate-spin')).toHaveCount(0);
    await expect.poll(()=>frame.evaluate(el=>{
      const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return hit===el;
    })).toBe(true);
  const box = (await frame.boundingBox())!;
  const display = (await surface.boundingBox())!;
  const move = -42;
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + move * display.width / 612, start.y, { steps: 9 });
  await page.mouse.up();
  await expect(page.getByText(/cross its PDF clip boundary/)).toBeVisible();
  await expect(page.getByTitle('Undo', { exact: true })).toBeDisabled();
  await frame.getByRole('button', { name: 'Keep editable copy', exact: true }).click();
  await expect(page.getByText('Editable copy placed', { exact: true })).toBeVisible();
  await expect(page.getByText(/Original PDF text remains visible and searchable/)).toBeVisible();
  await expect(page.getByTitle('Undo', { exact: true })).toBeEnabled();
  await page.getByRole('alert').filter({ hasText: 'Move text frame failed' })
    .getByRole('button', { name: 'Dismiss notification', exact: true }).click();

  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  const [saved] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Save Project', exact: true }).click(),
  ]);
  const project = await JSZip.loadAsync(await readFile((await saved.path())!));
  const pdf = await project.file('original.pdf')!.async('uint8array');
  expect(createHash('sha256').update(pdf).digest('hex')).toBe(fixture.input.sha256);
  const elements = JSON.parse(await project.file('writer-elements.json')!.async('string'));
  expect(elements).toEqual([expect.objectContaining({ type: 'textCallout', pageIndex: target.pageIndex, plainText: target.sourceText })]);
});
