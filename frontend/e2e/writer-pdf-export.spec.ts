import { editableCopyAction } from './fixtures/fileRecovery';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function createBlank(page: Page, mode: 'PDF' | 'Writer') {
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  await page.goto('.');
  await page.getByRole('button', { name: 'New Blank Document', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Blank Document' });
  await dialog.getByRole('tab', { name: mode, exact: true }).click();
  await dialog.getByRole('button', { name: mode === 'Writer' ? 'Create Writer document' : 'Create PDF', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function addStory(page: Page, blankWriter: boolean, paragraphs: string[], commit = true) {
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByRole('button', { name: 'Writer Box', exact: true }).click();
  if (blankWriter) {
    await page.getByTestId('writer-blank-page-canvas').first().click({ position: { x: 100, y: 130 } });
  }
  const editor = page.getByLabel('Writer rich text inline editor');
  if (!(await editor.isVisible())) {
    await page.locator('[data-writer-v2-element-id]').first().dblclick({ position: { x: 20, y: 15 } });
  }
  await expect(editor).toBeVisible();
  await editor.press('Control+A');
  await page.keyboard.insertText(paragraphs.join(' '));
  if (commit) {
    await editor.press('Control+Enter');
    await expect(editor).toHaveCount(0);
  }
}

async function removeRetiredExportStubs(page: Page) {
  // Pages can remove an old build's assets after the tab opens. Only simulate
  // removal of the redundant exporter modules that used to be fetched on click.
  await page.route(/\/assets\/(?:exportCurrentWriterPdf|roundTripPdfExport)-[^/]+\.js$/, route =>
    route.fulfill({ status: 404, contentType: 'text/html', body: 'Retired build asset' }));
}

async function download(page: Page, name: string) {
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const action = name === 'Download editable copy' ? await editableCopyAction(page) : page.getByRole('button', { name, exact: true });
  const [result] = await Promise.all([
    page.waitForEvent('download', { timeout: 10_000 }),
    action.click(),
  ]);
  return readFile(await result.path());
}

test('blank Writer Auto-flow exports every page in a PDF', async ({ page }) => {
  await createBlank(page, 'Writer');
  const expected = Array.from({ length: 470 }, (_, i) => 'Q' + String(i + 1).padStart(4, '0'));
  await addStory(page, true, expected);
  await page.getByRole('button', { name: 'Auto-flow to next page', exact: true }).click();
  await expect(page.getByText('Auto-flow on', { exact: true })).toBeVisible();
  const count = await page.getByTestId('writer-blank-page-canvas').count();
  expect(count).toBeGreaterThan(1);
  await removeRetiredExportStubs(page);
  const bytes = await download(page, 'Export flattened PDF');
  const pdf = await getDocument({ data: Uint8Array.from(bytes) }).promise;
  try {
    expect(pdf.numPages).toBe(count);
    const found: string[] = [];
    for (let i = 1; i <= count; i++) {
      const text = await (await pdf.getPage(i)).getTextContent();
      found.push(...(text.items.flatMap(item => 'str' in item ? [item.str] : []).join(' ').match(/Q\d{4}/g) ?? []));
    }
    expect(found).toEqual(expected);
  } finally { await pdf.destroy(); }
});

test('blank PDF can download an editable Writer box and reopen it', async ({ page, browser }) => {
  await createBlank(page, 'PDF');
  await addStory(page, false, ['WRITER-EDIT-SURVIVES']);
  await removeRetiredExportStubs(page);
  const bytes = await download(page, 'Download editable copy');
  const pdf = await getDocument({ data: Uint8Array.from(bytes) }).promise;
  try {
    expect(pdf.numPages).toBe(1);
    const text = await (await pdf.getPage(1)).getTextContent();
    expect(text.items.flatMap(item => 'str' in item ? [item.str] : []).join(' ')).toContain('WRITER-EDIT-SURVIVES');
    expect(Object.keys(await pdf.getAttachments() ?? {})).toContain('pdfhub-project.pdfhub.zip');
  } finally { await pdf.destroy(); }

  const reopen = await browser.newPage();
  try {
    await stubNativeFilePickers(reopen);
    await reopen.goto(page.url());
    await reopen.getByRole('button',{name:'New Blank Document',exact:true}).click();
    const dialog=reopen.getByRole('dialog',{name:'New Blank Document'});
    await dialog.getByRole('tab',{name:'Canvas / 3D Canvas'}).click();
    await dialog.getByRole('button',{name:'Create Canvas'}).click();
    const cad=reopen.getByRole('region',{name:'Standalone CAD workspace'});
    await expect(cad).toBeVisible();
    await reopen.getByRole('tab',{name:'File',exact:true}).click();
    let discard=false;
    const confirmations:string[]=[];
    reopen.on('dialog',async prompt=>{
      confirmations.push(prompt.message());
      if(discard)await prompt.accept();else await prompt.dismiss();
    });
    async function choosePdf(){
      const [choose]=await Promise.all([
        reopen.waitForEvent('filechooser'),
        reopen.getByRole('button',{name:'Open PDF',exact:true}).click(),
      ]);
      await choose.setFiles({ name: 'reopened-editable.pdf', mimeType: 'application/pdf', buffer: bytes });
    }
    await choosePdf();
    await expect.poll(()=>confirmations).toEqual([expect.stringContaining('Discard the current CAD drawing')]);
    await expect(cad).toBeVisible();
    await expect(reopen.getByText('reopened-editable.pdf',{exact:true})).toHaveCount(0);
    discard=true;
    await choosePdf();
    await expect(cad).toHaveCount(0);
    expect(confirmations).toHaveLength(2);
    await reopen.getByRole('tab', { name: 'Write', exact: true }).click();
    const box = reopen.locator('[data-writer-v2-element-id]').filter({ hasText: 'WRITER-EDIT-SURVIVES' });
    await expect(box).toHaveCount(1);
    await box.dblclick({ position: { x: 20, y: 15 } });
    await expect(reopen.getByLabel('Writer rich text inline editor')).toContainText('WRITER-EDIT-SURVIVES');
  } finally {
    await reopen.close();
  }
});

for (const action of ['Flatten', 'Editable PDF'] as const) {
  test(`Write ${action} preflight reads the open editor without a false warning`, async ({ page }) => {
    await createBlank(page, 'PDF');
    await addStory(page, false, ['LIVE-EDITOR-BEFORE-PREFLIGHT'], false);
    await expect(page.getByLabel('Writer rich text inline editor')).toBeVisible();
    if (action === 'Editable PDF') {
      await page.getByRole('button', { name: 'More', exact: true }).click();
    }
    const [result] = await Promise.all([
      page.waitForEvent('download', { timeout: 20_000 }),
      page.getByRole(action === 'Flatten' ? 'button' : 'menuitem', { name: action, exact: true }).click(),
    ]);
    await expect(page.getByRole('dialog', { name: 'Writer export preflight' })).toHaveCount(0);
    const pdf = await getDocument({ data: Uint8Array.from(await readFile(await result.path())) }).promise;
    try {
      const content = await (await pdf.getPage(1)).getTextContent();
      const text = content.items.flatMap(item => 'str' in item ? [item.str] : []).join(' ');
      expect(text.split('LIVE-EDITOR-BEFORE-PREFLIGHT')).toHaveLength(2);
      expect(Object.keys(await pdf.getAttachments() ?? {}).includes('pdfhub-project.pdfhub.zip')).toBe(action === 'Editable PDF');
    } finally { await pdf.destroy(); }
  });
}
