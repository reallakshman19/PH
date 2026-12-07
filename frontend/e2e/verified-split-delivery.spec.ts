import { editableCopyAction } from './fixtures/fileRecovery';
import { expect, test, type Page } from '@playwright/test';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const activePage = (page: Page) => page.locator('input[inputmode="numeric"][aria-label^="Page "]');
const undo = (page: Page) => page.getByTitle('Undo', { exact: true });
type Route = 'toolbar' | 'context' | 'strip' | 'macro';
type Outcome = 'saved' | 'cancelled' | 'denied' | 'unavailable' | 'write-failure' | 'close-failure' | 'mismatch' | 'occupied' | 'held';

async function fixture() {
  const pdf = await PDFDocument.create();
  for (const [i, label] of ['First retained sheet', 'Middle split sheet', 'Last retained sheet'].entries()) {
    const target = pdf.addPage([500 + i * 10, 700]);
    target.drawText(label, { x: 60, y: 590, size: 18 });
    if (i === 1) {
      target.setRotation(degrees(90));
      const note = pdf.context.obj({
        Type: 'Annot', Subtype: 'Text', P: target.ref, Rect: [133, 508, 156, 531],
        NM: PDFString.of('verified-split-note'), Contents: PDFString.of('An independent native note'),
      });
      target.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(note)]));
    }
  }
  return Buffer.from(await pdf.save());
}

async function open(page: Page, bytes: Buffer, name = 'verified-split.pdf') {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files', exact: true }).click(),
  ]);
  await chooser.setFiles({ name, mimeType: 'application/pdf', buffer: bytes });
}

async function ready(page: Page, pageNumber: number, count: number, label: string) {
  await expect(activePage(page)).toHaveAttribute('aria-label', `Page ${pageNumber} of ${count}`);
  await expect(page.locator(`[data-page="${pageNumber}"] [data-text-item]`).filter({ hasText: label })).toBeAttached();
}

async function setup(page: Page, outcome: Outcome, route: Route, input?: Buffer) {
  await open(page, input ?? await fixture());
  await ready(page, 1, 3, 'First retained sheet');
  await page.getByRole('tab', { name: 'Organize', exact: true }).click();
  await page.getByRole('button', { name: 'Pages', exact: true }).click();
  await page.locator('#thumbnail-2').click();
  await ready(page, 2, 3, 'Middle split sheet');
  await expect(page.getByRole('button', { name: 'Rotate selected or current pages' })).toBeEnabled();
  if (outcome !== 'unavailable') {
    await page.evaluate(async (mode) => {
      // Use a real OPFS file for the successful/occupied path. Mock only the
      // unautomatable OS picker and inject I/O faults at the handle boundary.
      const directory = await navigator.storage.getDirectory();
      const target = await directory.getFileHandle('picked-split-output', { create: true });
      if (mode === 'occupied') {
        const writable = await target.createWritable();
        await writable.write('PROTECT EXISTING BYTES');
        await writable.close();
      }
      window.showSaveFilePicker = async (options: unknown) => {
        document.documentElement.dataset.splitPickerPage = document.querySelector('input[inputmode="numeric"][aria-label^="Page "]')?.getAttribute('aria-label') ?? '';
        document.documentElement.dataset.splitActivation = String(navigator.userActivation.isActive);
        document.documentElement.dataset.splitPickerCalls = String(Number(document.documentElement.dataset.splitPickerCalls ?? 0) + 1);
        const details = options as { types: { accept: Record<string, string[]> }[] };
        document.documentElement.dataset.splitType = Object.keys(details.types[0].accept)[0];
        if (mode === 'cancelled') throw new DOMException('Cancelled', 'AbortError');
        if (mode === 'denied') throw new DOMException('Picker denied', 'NotAllowedError');
        if (mode === 'held') {
          await new Promise<void>((resolve) => document.addEventListener('release-split-picker', () => resolve(), { once: true }));
        }
        if (mode === 'write-failure' || mode === 'close-failure' || mode === 'mismatch') {
          return {
            getFile: () => target.getFile(),
            createWritable: async () => {
              const writable = mode === 'mismatch' ? await target.createWritable() : null;
              return {
                write: async (data: ArrayBuffer) => {
                  if (mode === 'write-failure') throw new DOMException('Write failed', 'NotAllowedError');
                  if (writable) {
                    const corrupt = new Uint8Array(data.slice(0));
                    corrupt[0] ^= 1; // same length, different bytes
                    await writable.write(corrupt);
                  }
                },
                close: async () => {
                  if (mode === 'close-failure') throw new DOMException('Close failed', 'NotReadableError');
                  await writable?.close();
                },
              };
            },
          } as unknown as FileSystemFileHandle;
        }
        if (mode === 'saved') {
          return {
            name: target.name,
            isSameEntry: (other: FileSystemHandle) => target.isSameEntry(other),
            getFile: () => target.getFile(),
            createWritable: async () => {
              document.documentElement.dataset.splitWriteCalls = String(Number(document.documentElement.dataset.splitWriteCalls ?? 0) + 1);
              document.documentElement.dataset.splitWritePage = document.querySelector('input[inputmode="numeric"][aria-label^="Page "]')?.getAttribute('aria-label') ?? '';
              return target.createWritable();
            },
          } as FileSystemFileHandle;
        }
        return target;
      };
    }, outcome);
  }
  if (route === 'macro') return;
  if (route === 'toolbar') {
    await page.getByRole('button', { name: 'Split selected or current pages', exact: true }).click();
  } else if (route === 'context') {
    await page.locator('#thumbnail-2').click({ button: 'right' });
    await page.getByRole('button', { name: 'Split Pages...', exact: true }).click();
  } else {
    await page.getByRole('button', { name: 'Page actions', exact: true }).click();
    await page.getByRole('group', { name: 'Page actions' }).getByRole('button', { name: 'Split pages', exact: true }).click();
  }
  await expect(page.getByTestId('extract-page-range-input')).toHaveValue('2');
}

async function runBuiltInMacroSplit(page: Page) {
  await page.getByRole('tab', { name: 'Automate', exact: true }).click();
  await page.getByTestId('automate-workflows-dropdown').click();
  await page.getByRole('menuitem', { name: 'Split Selected Pages', exact: true }).click();
}

for (const outcome of ['cancelled', 'denied'] as const) {
  test(`Macro Split ${outcome}: keeps three source pages and saves once on retry after reload`, async ({ page }) => {
    const source = await fixture();
    let downloads = 0;
    page.on('download', () => { downloads++; });
    await setup(page, outcome, 'macro', source);
    await runBuiltInMacroSplit(page);
    // Old behavior queues an unverified output and has already removed the page.
    await expect(page.getByText(outcome === 'cancelled' ? 'Split Cancelled' : 'Split Not Completed', { exact: true })).toBeVisible();
    await ready(page, 2, 3, 'Middle split sheet');
    expect(downloads).toBe(0);
    await expect(undo(page)).toBeDisabled();
    expect(await page.evaluate(async () => {
      const dir = await navigator.storage.getDirectory();
      return (await (await dir.getFileHandle('picked-split-output')).getFile()).size;
    })).toBe(0);

    await page.reload();
    await setup(page, 'saved', 'macro', source);
    await runBuiltInMacroSplit(page);
    await expect(page.getByText('Split Complete', { exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-split-picker-page', 'Page 2 of 3');
    await expect(page.locator('html')).toHaveAttribute('data-split-activation', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-split-picker-calls', '1');
    await expect(page.locator('html')).toHaveAttribute('data-split-write-calls', '1');
    await expect(page.locator('html')).toHaveAttribute('data-split-write-page', 'Page 2 of 3');
    await ready(page, 2, 2, 'Last retained sheet');
    expect(downloads).toBe(0);

    const raw = await page.evaluate(async () => {
      const dir = await navigator.storage.getDirectory();
      return Array.from(new Uint8Array(await (await (await dir.getFileHandle('picked-split-output')).getFile()).arrayBuffer()));
    });
    const output = await PDFDocument.load(Uint8Array.from(raw));
    expect(output.getPages().map((p) => p.getWidth())).toEqual([510]);
    const note = output.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    expect(note.get(PDFName.of('P'))?.toString()).toBe(output.getPage(0).ref.toString());

    await page.getByRole('tab', { name: 'Organize', exact: true }).click();
    await undo(page).click();
    await expect(activePage(page)).toHaveAttribute('aria-label', /of 3$/);
    await expect(undo(page)).toBeDisabled();
  });
}

test('Macro Split rejects a changed selection while the picker is open', async ({ page }) => {
  await setup(page, 'held', 'macro');
  await runBuiltInMacroSplit(page);
  await expect(page.locator('html')).toHaveAttribute('data-split-picker-page', 'Page 2 of 3');
  await activePage(page).fill('1');
  await activePage(page).press('Enter');
  await ready(page, 1, 3, 'First retained sheet');
  await page.evaluate(() => document.dispatchEvent(new Event('release-split-picker')));
  await expect(page.getByText(/selected pages changed during Macro Split/)).toBeVisible();
  await ready(page, 1, 3, 'First retained sheet');
  expect(await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory();
    return (await (await dir.getFileHandle('picked-split-output')).getFile()).size;
  })).toBe(0);
});

async function openSplitBuilder(page: Page, mixed = false) {
  await page.getByRole('tab', { name: 'Automate', exact: true }).click();
  await page.getByTestId('automate-open-macro-studio').click();
  const builder = page.locator('[data-macro-builder="true"]');
  await builder.getByTestId('macro-builder-advanced').locator('summary').click();
  await builder.getByLabel('Macro JSON').fill(JSON.stringify({
    id: 'split-verified-control',
    name: 'Verified Split Control',
    steps: [
      ...(mixed ? [{ op: 'rotate_pages', selector: { mode: 'current' }, degrees: 90 }] : []),
      { op: 'split_pages', selector: { mode: 'selected' }, outputName: 'selected-split.pdf' },
    ],
  }));
  await builder.getByRole('button', { name: 'Import JSON' }).click();
  await expect(builder.getByText('Recipe is valid.')).toBeVisible();
  return builder;
}

test('Macro Builder Split runs directly and commits only after verified delivery', async ({ page }) => {
  await setup(page, 'saved', 'macro');
  const builder = await openSplitBuilder(page);
  const run = builder.getByTestId('macro-builder-run');
  await expect(run).toBeEnabled();
  await expect(activePage(page)).toHaveAttribute('aria-label', 'Page 2 of 3');
  await run.click();
  await expect(builder.getByRole('status').filter({ hasText: /Verified .* then removed 1 page/ })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-split-picker-page', 'Page 2 of 3');
  await expect(page.locator('html')).toHaveAttribute('data-split-picker-calls', '1');
  await expect(activePage(page)).toHaveAttribute('aria-label', /of 2$/);
});

test('Compound Macro Split produces separate outputs and preserves the original', async ({ page }) => {
  await setup(page, 'saved', 'macro');
  const builder = await openSplitBuilder(page, true);
  await builder.getByTestId('macro-builder-test-run').click();
  await builder.getByTestId('macro-builder-run').click();
  await expect(builder.getByText(/Workflow ran on a separate copy. Original unchanged/)).toBeVisible({timeout:30_000});
  await expect(page.locator('html')).not.toHaveAttribute('data-split-picker-calls', /.+/);
  await expect(activePage(page)).toHaveAttribute('aria-label', 'Page 2 of 3');
  await builder.getByRole('button', { name: 'Close', exact: true }).click();
  const queue=page.getByTestId('macro-output-queue');
  await expect(queue.getByText('selected-split.pdf',{exact:true})).toBeVisible();
  await expect(queue.getByText(/^Workflow-.*\.pdf$/)).toBeVisible();
  await page.getByRole('tab', { name: 'Organize', exact: true }).click();
  await expect(undo(page)).toBeDisabled();
});

async function save(page: Page) {
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    (await editableCopyAction(page)).click(),
  ]);
  const stream = await download.createReadStream();
  if (!stream) throw new Error('No saved PDF stream');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

for (const [route, zip] of [['toolbar', false], ['context', true], ['strip', false]] as const) {
  test(`${route} Split checks real readback before removing pages and creates one undo step`, async ({ page, browser }) => {
    await setup(page, 'saved', route);
    if (zip) await page.getByTestId('extract-zip-checkbox').check();
    await page.getByTestId('extract-submit-button').click();
    await expect(page.getByText('Split Complete', { exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-split-picker-page', 'Page 2 of 3');
    await expect(page.locator('html')).toHaveAttribute('data-split-type', zip ? 'application/zip' : 'application/pdf');
    await ready(page, 2, 2, 'Last retained sheet');

    const raw = await page.evaluate(async () => {
      const dir = await navigator.storage.getDirectory();
      const handle = await dir.getFileHandle('picked-split-output');
      return Array.from(new Uint8Array(await (await handle.getFile()).arrayBuffer()));
    });
    let extracted: Buffer = Buffer.from(raw);
    if (zip) {
      const archive = await JSZip.loadAsync(extracted, { checkCRC32: true });
      const files = Object.values(archive.files).filter((entry) => !entry.dir);
      expect(files).toHaveLength(1);
      expect(files[0].name).toMatch(/_page_002\.pdf$/);
      extracted = Buffer.from(await files[0].async('uint8array'));
    }
    const pdf = await PDFDocument.load(extracted);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPage(0).getRotation().angle).toBe(90);
    const notes = pdf.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    expect(notes.size()).toBe(1);
    const note = notes.lookup(0, PDFDict);
    const body = note.lookup(PDFName.of('Contents'));
    expect(body instanceof PDFString || body instanceof PDFHexString ? body.decodeText() : null).toBe('An independent native note');
    expect(note.get(PDFName.of('P'))?.toString()).toBe(pdf.getPage(0).ref.toString());

    const remainder = await save(page);
    expect((await PDFDocument.load(remainder)).getPages().map((p) => p.getWidth())).toEqual([500, 520]);
    const fresh = await browser.newContext();
    try {
      const reopened = await fresh.newPage();
      await open(reopened, extracted, 'saved-split.pdf');
      await ready(reopened, 1, 1, 'Middle split sheet');
    } finally { await fresh.close(); }

    await page.getByRole('tab', { name: 'Organize', exact: true }).click();
    await expect(undo(page)).toBeEnabled();
    await undo(page).click();
    await expect(activePage(page)).toHaveAttribute('aria-label', /of 3$/);
    await activePage(page).fill('2');
    await activePage(page).press('Enter');
    await ready(page, 2, 3, 'Middle split sheet');
    await expect(undo(page)).toBeDisabled();
  });
}

const failures = [
  ['cancelled', 'Split Cancelled', /No pages removed/],
  ['denied', 'Split Not Completed', /Picker denied/],
  ['unavailable', 'Split Needs a Verifiable Save', /Use Extract/],
  ['write-failure', 'Split Not Completed', /Write failed/],
  ['close-failure', 'Split Not Completed', /Close failed/],
  ['mismatch', 'Split Not Completed', /saved file did not match/],
  ['occupied', 'Split Not Completed', /will not overwrite an existing file/],
] as const;
for (const [outcome, title, detail] of failures) {
  test(`Split ${outcome}: keeps selected page, revision and download state unchanged`, async ({ page }) => {
    let downloads = 0;
    const errors: string[] = [];
    page.on('download', () => { downloads++; });
    page.on('pageerror', (err) => errors.push(err.name));
    await setup(page, outcome, 'context');
    if (outcome === 'mismatch') await page.getByTestId('extract-zip-checkbox').check();
    await page.getByTestId('extract-submit-button').click();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
    await expect(page.getByText(detail)).toBeVisible();
    await ready(page, 2, 3, 'Middle split sheet');
    await expect(undo(page)).toBeDisabled();
    expect(downloads).toBe(0);
    expect(errors).toEqual([]);
    if (outcome === 'occupied') {
      const current = await page.evaluate(async () => {
        const dir = await navigator.storage.getDirectory();
        return (await (await dir.getFileHandle('picked-split-output')).getFile()).text();
      });
      expect(current).toBe('PROTECT EXISTING BYTES');
    }
  });
}

test('Split cannot delete from a newer revision when another edit is made during the picker', async ({ page }) => {
  await setup(page, 'held', 'toolbar');
  await page.getByTestId('extract-submit-button').click();
  await expect(page.locator('html')).toHaveAttribute('data-split-picker-page', 'Page 2 of 3');
  await page.getByRole('button', { name: 'Rotate selected or current pages' }).click();
  await expect(page.getByText('Rotated 1 page(s) by 90°.')).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event('release-split-picker')));
  await expect(page.getByText('Split Not Completed', { exact: true })).toBeVisible();
  await expect(page.getByText(/No pages removed/)).toBeVisible();
  await ready(page, 2, 3, 'Middle split sheet');
  const size = await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory();
    return (await (await dir.getFileHandle('picked-split-output')).getFile()).size;
  });
  expect(size).toBe(0);
});


test('Split refuses a form-bearing copy that the page copier cannot preserve', async ({ page }) => {
  const pdf = await PDFDocument.load(await fixture());
  const field = pdf.getForm().createTextField('Unsplit inspection form');
  field.addToPage(pdf.getPage(1), { x: 60, y: 430, width: 170, height: 25 });
  field.setText('Keep this value');
  await setup(page, 'saved', 'context', Buffer.from(await pdf.save()));
  await page.getByTestId('extract-submit-button').click();
  await expect(page.getByText('Split Not Completed', { exact: true })).toBeVisible();
  await expect(page.getByText(/cannot safely preserve the interactive form/)).toBeVisible();
  await ready(page, 2, 3, 'Middle split sheet');
  await expect(undo(page)).toBeDisabled();
  const bytes = await save(page);
  const unchanged = await PDFDocument.load(bytes);
  expect(unchanged.getPageCount()).toBe(3);
  expect(unchanged.getForm().getTextField('Unsplit inspection form').getText()).toBe('Keep this value');
});
