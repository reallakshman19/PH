import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { buildTestPdf } from './fixtures/testPdf';
import * as pdfLib from 'pdf-lib';
import { captureIncrementalPdfBaseline, serializeIncrementalPdfUpdate } from '../src/core/pdf/incrementalPdfUpdate';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const sheet = (page: Page) => page.locator('[data-page="1"]');
const editor = (page: Page) => page.getByLabel('Writer rich text inline editor');
const file = (bytes: Uint8Array) => ({ name: 'unified-save.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

async function open(page: Page, bytes: Uint8Array, byWriter = false) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  if (byWriter) {
    await page.getByRole('tab', { name: 'Write', exact: true }).click();
    await page.getByLabel('Import editable Writer project or PDF').setInputFiles(file(bytes));
  } else {
    const picker = page.waitForEvent('filechooser');
    await button(page, 'Browse Files').click();
    await (await picker).setFiles(file(bytes));
  }
  await expect(sheet(page).locator('canvas').first()).toBeVisible();
}

async function save(page: Page) {
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    button(page, 'Save').click(),
  ]);
  return new Uint8Array(await readFile(await download.path()));
}

async function addNote(page: Page, x: number) {
  await page.getByRole('tab', { name: 'Annotate', exact: true }).click();
  await button(page, 'Comment').click();
  await sheet(page).click({ position: { x, y: 410 } });
}

async function assertExternalView(bytes: Uint8Array, noteCount: number, present: string, absent: string) {
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getForm().getTextField('control-field').getText()).toBe('form control');
  const notes = pdf.getPage(0).node.Annots()!.asArray().filter(ref => (
    pdf.context.lookupMaybe(ref, PDFDict)?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Text'
  ));
  expect(notes).toHaveLength(noteCount);
  const doc = await getDocument({ data: Uint8Array.from(bytes) }).promise;
  try {
    const p = await doc.getPage(1);
    const texts = (await p.getTextContent()).items.flatMap(item => 'str' in item ? [item.str] : []);
    expect(texts.join(' ')).toContain('Source page marker');
    expect(texts.join(' ').split(present)).toHaveLength(2);
    expect(texts.join(' ')).not.toContain(absent);
    const attachments = await doc.getAttachments();
    expect(Object.keys(attachments ?? {}).filter(key => key === 'pdfhub-project.pdfhub.zip')).toHaveLength(1);
  } finally { await doc.destroy(); }
}

test('File Save retains the same native and Writer document through two fresh-session cycles', async ({ page, browser }) => {
  test.setTimeout(95000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const source = await PDFDocument.load(await buildTestPdf({ bodyLines: ['Source page marker'] }));
  const control = source.getForm().createTextField('control-field');
  control.setText('form control');
  control.addToPage(source.getPage(0), { x: 90, y: 130, width: 120, height: 24 });
  await open(page, await source.save());
  await addNote(page, 120);
  await expect(sheet(page).locator('[data-annotation-type="comment"]')).toHaveCount(1);
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await button(page, 'Writer Box').click();
  const edit = editor(page);
  await expect(edit).toBeVisible();
  await edit.press('Control+A'); await edit.press('Backspace');
  await edit.evaluate(e => {
    const data = new DataTransfer();
    data.setData('text/html', '<p style="font-family:Arial;tab-stops:left 40pt">1.2<span style="mso-tab-count:1">&nbsp;</span><span style="background-color:yellow">WRITER-CYCLE-ONE</span></p>');
    e.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  });
  await expect(edit.getByText('WRITER-CYCLE-ONE', { exact: true })).toBeVisible();
  // Leave the editor open when invoking Save.
  const first = await save(page);
  await assertExternalView(first, 1, 'WRITER-CYCLE-ONE', 'WRITER-CYCLE-TWO');

  const fresh = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const final = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  try {
    const p = await fresh.newPage();
    await open(p, first);
    await addNote(p, 210);
    await expect(sheet(p).locator('[data-annotation-type="comment"]')).toHaveCount(2);
    await p.getByRole('tab', { name: 'Write', exact: true }).click();
    const box = p.locator('[data-writer-v2-element-id]');
    await expect(box).toHaveCount(1);
    await expect(box.getByText('WRITER-CYCLE-ONE', { exact: true })).toHaveCSS('background-color', 'rgb(255, 255, 0)');
    await box.dblclick({ position: { x: 55, y: 16 } });
    const secondEditor = editor(p);
    await expect(secondEditor).toBeVisible();
    await secondEditor.getByText('WRITER-CYCLE-ONE', { exact: true }).evaluate(el => {
      const text = el.firstChild!;
      const selection = window.getSelection()!;
      selection.setBaseAndExtent(text, text.textContent!.length - 3, text, text.textContent!.length);
    });
    await p.keyboard.insertText('TWO');
    await expect(secondEditor.getByText('WRITER-CYCLE-TWO', { exact: true })).toBeVisible();
    // The current editor must be committed, but a cancelled native write
    // must not clear the dirty state or start a hidden download.
    await p.evaluate(() => {
      window.showSaveFilePicker = async () => { throw new DOMException('cancelled on purpose', 'AbortError'); };
    });
    let unwantedDownloads = 0;
    const observeDownload = () => { unwantedDownloads++; };
    p.on('download', observeDownload);
    await p.getByRole('tab', { name: 'File', exact: true }).click();
    await button(p, 'Save').click();
    await expect(p.getByText('Save cancelled. No download started.', { exact: true }).first()).toBeVisible();
    await expect(button(p, 'Save').locator('.bg-blue-500')).toHaveCount(1);
    expect(unwantedDownloads).toBe(0);
    p.off('download', observeDownload);
    await p.evaluate(() => { Reflect.deleteProperty(window, 'showSaveFilePicker'); });
    const second = await save(p);
    await assertExternalView(second, 2, 'WRITER-CYCLE-TWO', 'WRITER-CYCLE-ONE');

    const q = await final.newPage();
    await open(q, second, true);
    await q.getByRole('tab', { name: 'Write', exact: true }).click();
    const reopened = q.locator('[data-writer-v2-element-id]');
    await expect(reopened).toHaveCount(1);
    await expect(reopened.getByText('WRITER-CYCLE-TWO', { exact: true })).toHaveCSS('background-color', 'rgb(255, 255, 0)');
    const tab = reopened.locator('.writer-v2-editor-tab');
    await expect(tab).toHaveCSS('display', 'inline-block');
    expect(await tab.textContent()).toBe('\t');

    // A later external incremental revision must not be silently reverted
    // to the embedded PDF prefix. Keep viewable bytes and block overwrite.
    const changed = await PDFDocument.load(second);
    const baseline = captureIncrementalPdfBaseline(changed, pdfLib, second)!;
    changed.getPage(0).drawText('External revision marker', { x: 80, y: 45 });
    const external = await serializeIncrementalPdfUpdate(changed, pdfLib, baseline);
    const r = await (await browser.newContext({ viewport: { width: 1440, height: 960 } })).newPage();
    try {
      await open(r, external.bytes);
      await expect(r.getByText('Writer layer could not be restored', { exact: true })).toBeVisible();
      await expect(r.locator('[data-text-item]').filter({ hasText: 'External revision marker' })).toBeVisible();
      await r.getByRole('tab', { name: 'File', exact: true }).click();
      const [recovery] = await Promise.all([r.waitForEvent('download'), button(r, 'Save').click()]);
      expect(recovery.suggestedFilename()).toContain('-editable-with-warnings.pdf');
      await expect(r.getByText(/Embedded Writer data could not be restored/).first()).toBeVisible();
      const recoveredPdf = await PDFDocument.load(await readFile(await recovery.path()));
      expect(recoveredPdf.getPageCount()).toBe(1);
      await expect(r.locator('[data-text-item]').filter({ hasText: 'External revision marker' })).toBeVisible();
    } finally { await r.context().close(); }
  } finally { await fresh.close(); await final.close(); }
});

test('a newer Writer edit stays unsaved while the previous PDF write closes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await open(page, await buildTestPdf({ bodyLines: ['PDF snapshot race fixture'] }));
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await button(page, 'Writer Box').click();
  const edit = editor(page);
  await expect(edit).toBeVisible();
  await edit.press('Control+A');
  await page.keyboard.insertText('SNAPSHOT-BEFORE');
  await edit.press('Control+Enter');
  const box = page.locator('[data-writer-v2-element-id]').first();
  await expect(box.getByText('SNAPSHOT-BEFORE')).toBeVisible();
  await page.evaluate(() => {
    const signals = document.documentElement.dataset;
    window.showSaveFilePicker = async () => {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle('save-race.pdf', { create: true });
      return {
        createWritable: async () => {
          const writable = await handle.createWritable();
          return {
            write: (bytes: ArrayBuffer) => writable.write(bytes),
            close: async () => {
              signals.savePaused = 'true';
              await new Promise<void>(resolve => document.addEventListener('test-finish-save', () => resolve(), { once: true }));
              await writable.close();
            },
          };
        },
      } as FileSystemFileHandle;
    };
  });
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  await button(page, 'Save').click();
  await expect(page.locator('html')).toHaveAttribute('data-save-paused', 'true');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await box.dblclick({ position: { x: 45, y: 16 } });
  await expect(edit).toBeVisible();
  await edit.press('Control+A'); await page.keyboard.insertText('SNAPSHOT-AFTER'); await edit.press('Control+Enter');
  await expect(box.getByText('SNAPSHOT-AFTER')).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event('test-finish-save')));
  await expect(page.getByText(/newer changes remain unsaved/).first()).toBeVisible();
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  await expect(button(page, 'Save').locator('.bg-blue-500')).toHaveCount(1);

  const saved = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const h = await root.getFileHandle('save-race.pdf');
    return [...new Uint8Array(await (await h.getFile()).arrayBuffer())];
  });
  const pdf = await getDocument({ data: Uint8Array.from(saved) }).promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    const text = content.items.flatMap(item => 'str' in item ? [item.str] : []).join(' ');
    expect(text).toContain('SNAPSHOT-BEFORE');
    expect(text).not.toContain('SNAPSHOT-AFTER');
  } finally { await pdf.destroy(); }
});

const boundFile = 'bound-writer-test.pdf';

async function writeBoundFile(page: Page, bytes: Uint8Array) {
  await page.evaluate(async ({ name, data }) => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(Uint8Array.from(data));
    await writable.close();
  }, { name: boundFile, data: [...bytes] });
}

async function readBoundFile(page: Page) {
  const data = await page.evaluate(async name => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(name);
    return [...new Uint8Array(await (await handle.getFile()).arrayBuffer())];
  }, boundFile);
  return Uint8Array.from(data);
}

// Stub only the OS selection. The file itself uses real Chromium file streams.
async function openBoundFile(page: Page) {
  await page.evaluate(name => {
    window.showOpenFilePicker = async () => [
      await (await navigator.storage.getDirectory()).getFileHandle(name),
    ];
  }, boundFile);
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  await button(page, 'Open PDF').click();
  await expect(sheet(page).locator('canvas').first()).toBeVisible();
}

async function writeTextToBox(page: Page, text: string, existing = false) {
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  const box = page.locator('[data-writer-v2-element-id]').first();
  if (existing) await box.dblclick({ position: { x: 45, y: 16 } });
  else await button(page, 'Writer Box').click();
  const edit = editor(page);
  await expect(edit).toBeVisible();
  await edit.press('Control+A');
  await page.keyboard.insertText(text);
  await edit.press('Control+Enter');
  await expect(box.getByText(text, { exact: true })).toBeVisible();
}

async function saveBoundFile(page: Page, successCount: number) {
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  await button(page, 'Save').click();
  await expect(page.getByText('Saved Successfully', { exact: true })).toHaveCount(successCount);
}

test('a disk close failure is not picker cancellation or a completed Save', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const source = await buildTestPdf({ bodyLines: ['Save close failure control'] });
  await open(page, source);
  await writeBoundFile(page, source);
  await addNote(page, 120);
  await expect(sheet(page).locator('[data-annotation-type="comment"]')).toHaveCount(1);
  await page.evaluate(name => {
    window.showSaveFilePicker = async () => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle(name);
      return {
        createWritable: async () => {
          const writable = await handle.createWritable();
          return {
            write: (bytes: ArrayBuffer) => writable.write(bytes),
            close: async () => { throw new DOMException('Simulated closing failure', 'AbortError'); },
            abort: () => writable.abort(),
          };
        },
      } as FileSystemFileHandle;
    };
  }, boundFile);

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [copy] = await Promise.all([page.waitForEvent('download'), button(page, 'Save').click()]);
  await expect(page.getByText('Save recovered as download', { exact: true })).toBeVisible();
  await expect(page.getByText(/browser could not finish saving the selected file/).first()).toBeVisible();
  await expect(page.getByText('Save Cancelled', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Saved Successfully', { exact: true })).toHaveCount(0);
  await expect(button(page, 'Save').locator('.bg-blue-500')).toHaveCount(1);
  expect(Buffer.from(await readBoundFile(page))).toEqual(Buffer.from(source));
  const pdf = await PDFDocument.load(await readFile(await copy.path()));
  expect(pdf.getPageCount()).toBe(1);
  const annotation = pdf.getPage(0).node.Annots()!.lookup(0, PDFDict);
  expect(annotation.lookup(PDFName.of('Subtype'), PDFName).decodeText()).toBe('Text');
  expect(Buffer.from(await readBoundFile(page))).toEqual(Buffer.from(source));
});

test('blocks overwrite of a file edited outside DocSpace and leaves an editable copy available', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('./');
  const bytes = await buildTestPdf({ bodyLines: ['Bound source marker'] });
  await writeBoundFile(page, bytes);
  await openBoundFile(page);
  await writeTextToBox(page, 'LOCAL-WRITER-EDIT');

  const changed = await PDFDocument.load(bytes);
  changed.setTitle('EXTERNAL-EDITOR-REVISION');
  const foreignBytes = await changed.save();
  await writeBoundFile(page, foreignBytes);
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [copy] = await Promise.all([page.waitForEvent('download'), button(page, 'Save').click()]);
  await expect(page.getByText(/file on disk changed since it was opened or last saved/).first()).toBeVisible();
  await expect(page.getByText('Saved Successfully', { exact: true })).toHaveCount(0);
  await expect(button(page, 'Save').locator('.bg-blue-500')).toHaveCount(1);
  expect(Buffer.from(await readBoundFile(page))).toEqual(Buffer.from(foreignBytes));

  expect(copy.suggestedFilename()).toBe('bound-writer-test-editable-recovery.pdf');
  const fresh = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  try {
    const copyPage = await fresh.newPage();
    await open(copyPage, new Uint8Array(await readFile(await copy.path())));
    await expect(copyPage.locator('[data-writer-v2-element-id]')).toHaveCount(1);
    await writeTextToBox(copyPage, 'EDITED-IN-THE-COPY', true);
  } finally { await fresh.close(); }
  expect(Buffer.from(await readBoundFile(page))).toEqual(Buffer.from(foreignBytes));
  await expect(button(page, 'Save').locator('.bg-blue-500')).toHaveCount(1);
});

test('refreshes the retained fingerprint after each save and uses the raw outer PDF on Writer reopen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('./');
  await writeBoundFile(page, await buildTestPdf({ bodyLines: ['Bound source marker'] }));
  await openBoundFile(page);
  await writeTextToBox(page, 'FIRST-WRITER-SAVE');
  await saveBoundFile(page, 1);

  await writeTextToBox(page, 'SECOND-WRITER-SAVE', true);
  await saveBoundFile(page, 2);
  const beforeReopen = await readBoundFile(page);
  await page.reload();
  await openBoundFile(page);
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  const box = page.locator('[data-writer-v2-element-id]');
  await expect(box).toHaveCount(1);
  await expect(box.getByText('SECOND-WRITER-SAVE', { exact: true })).toBeVisible();
  await writeTextToBox(page, 'THIRD-WRITER-SAVE', true);
  await saveBoundFile(page, 1);
  const afterReopen = await readBoundFile(page);
  expect(Buffer.from(afterReopen)).not.toEqual(Buffer.from(beforeReopen));
  const pdf = await getDocument({ data: Uint8Array.from(afterReopen) }).promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    const text = content.items.flatMap(item => 'str' in item ? [item.str] : []).join(' ');
    expect(text.split('THIRD-WRITER-SAVE')).toHaveLength(2);
    expect(text).not.toContain('SECOND-WRITER-SAVE');
  } finally { await pdf.destroy(); }
});

test('File and Write flatten the full recovered PDF without losing Writer text or native paint', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await open(page, await buildTestPdf({ bodyLines: ['FLATTEN-SOURCE-MARKER'] }));
  await addNote(page, 120);
  await expect(sheet(page).locator('[data-annotation-type="comment"]')).toHaveCount(1);
  await writeTextToBox(page, 'FLATTEN-WRITER-MARKER');
  const saved = await save(page);
  const fresh = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  try {
    const reopened = await fresh.newPage();
    await open(reopened, saved);
    await expect(reopened.locator('[data-writer-v2-element-id]')).toHaveCount(1);
    for (const [tab, action] of [['File', 'Export flattened PDF'], ['Write', 'Flatten']]) {
      await reopened.getByRole('tab', { name: tab, exact: true }).click();
      const [output] = await Promise.all([reopened.waitForEvent('download'), button(reopened, action).click()]);
      const bytes = new Uint8Array(await readFile(await output.path()));
      const native = await PDFDocument.load(bytes);
      expect(native.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
      // The app's sticky-note icon has no /AP; native flatten bakes its yellow
      // fill into page operators instead of leaving a review annotation.
      const contents = native.getPage(0).node.Contents();
      const streams = contents instanceof PDFArray ? contents.asArray() : [contents];
      const commands = streams.map(stream => native.context.lookup(stream))
        .filter(stream => stream instanceof PDFRawStream)
        .map(stream => Buffer.from(decodePDFRawStream(stream).decode()).toString('ascii')).join('\n');
      expect(commands).toContain('1 0.89 0.32 rg');
      const doc = await getDocument({ data: Uint8Array.from(bytes) }).promise;
      try {
        const content = await (await doc.getPage(1)).getTextContent();
        const text = content.items.flatMap(item => 'str' in item ? [item.str] : []).join(' ');
        expect(text).toContain('FLATTEN-SOURCE-MARKER');
        expect(text.split('FLATTEN-WRITER-MARKER')).toHaveLength(2);
        expect(await doc.getAttachments()).toBeNull();
      } finally { await doc.destroy(); }
    }
  } finally { await fresh.close(); }
});

test('File Recovery backs up annotations and imports only into the matching unchanged PDF', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const original = await buildTestPdf({ bodyLines: ['RECOVERY-SOURCE-MARKER'] });
  await open(page, original);
  await addNote(page, 125);
  await expect(sheet(page).locator('[data-annotation-type="comment"]')).toHaveCount(1);
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  await button(page, 'Recovery').click();
  const [backup] = await Promise.all([
    page.waitForEvent('download'),
    button(page, 'Download recovery data').click(),
  ]);
  expect(backup.suggestedFilename()).toBe('unified-save-annotation-recovery.json');
  const bytes = await readFile(await backup.path());
  const bytesFile = { name: backup.suggestedFilename(), mimeType: 'application/json', buffer: bytes };
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  try {
    const recipient = await context.newPage();
    const importBackup = async () => {
      await recipient.getByRole('tab', { name: 'File', exact: true }).click();
      await button(recipient, 'Recovery').click();
      const [picker] = await Promise.all([
        recipient.waitForEvent('filechooser'),
        button(recipient, 'Import recovery data').click(),
      ]);
      await picker.setFiles(bytesFile);
    };
    await open(recipient, await buildTestPdf({ bodyLines: ['UNRELATED-DOCUMENT'] }));
    await importBackup();
    await expect(recipient.getByText(/Open the matching original PDF/)).toBeVisible();
    await expect(sheet(recipient).locator('[data-annotation-type="comment"]')).toHaveCount(0);
    await open(recipient, original);
    await importBackup();
    await expect(sheet(recipient).locator('[data-annotation-type="comment"]')).toHaveCount(1);
    await importBackup();
    await expect(recipient.getByText(/1 existing or duplicate records skipped/).last()).toBeVisible();
    await expect(sheet(recipient).locator('[data-annotation-type="comment"]')).toHaveCount(1);
  } finally { await context.close(); }
});

test('File Recovery can reopen a dismissed Writer draft and restore it to the exact PDF', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const original = await buildTestPdf({ bodyLines: ['WRITER-RECOVERY-SOURCE'] });
  await open(page, original);
  await page.clock.install();
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await button(page, 'Writer Box').click();
  const draftEditor = editor(page);
  await expect(draftEditor).toBeVisible();
  await draftEditor.press('Control+A');
  await page.keyboard.insertText('SAVED-WRITER-DRAFT');
  await draftEditor.press('Control+Enter');
  await expect(draftEditor).toHaveCount(0);
  await page.clock.runFor(6000);
  const reopened = await context.newPage();
  await reopened.setViewportSize({ width: 1440, height: 960 });
  try {
    await open(reopened, original);
    await expect(reopened.getByText('SAVED-WRITER-DRAFT', { exact: true }).first()).toBeVisible();
    await reopened.getByRole('tab', { name: 'File', exact: true }).click();
    const openDraft = async () => {
      await button(reopened, 'Recovery').click();
      await button(reopened, 'Recover Writer draft').click();
    };
    const banner = reopened.getByRole('status', { name: 'Recover Writer V2 draft' });
    await openDraft();
    await expect(banner.getByText('Recover Writer draft?')).toBeVisible();
    await banner.getByRole('button', { name: 'Dismiss Writer draft recovery' }).click();
    await expect(banner).toHaveCount(0);
    await openDraft();
    await expect(banner.getByText('Recover Writer draft?')).toBeVisible();
    await banner.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(reopened.getByText('SAVED-WRITER-DRAFT', { exact: true }).first()).toBeVisible();
  } finally { await reopened.close(); }
});
