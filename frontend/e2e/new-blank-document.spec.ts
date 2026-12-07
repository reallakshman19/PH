import { engineeringTools, openCanvasCadSheet, openEnggTools, openMtoTakeoff } from './fixtures/enggTools';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import JSZip from 'jszip';

async function openChooser(page: Page, fromFile = false) {
  if (fromFile) await page.getByRole('tab', { name: 'File' }).click();
  const start = fromFile
    ? page.getByRole('button', { name: 'New Blank Document', exact: true }).first()
    : page.getByRole('button', { name: 'New Blank Document', exact: true });
  await start.click();
  const dialog = page.getByRole('dialog', { name: 'New Blank Document' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function downloadPdfBytes(page: Page) {
  await page.getByRole('tab', { name: 'File' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  return readFile(await download.path());
}

test('blank PDF keeps per-mode drafts and saves the requested page geometry', async ({ page }) => {
  await stubNativeFilePickers(page);
  await page.goto('/');
  let dialog = await openChooser(page);
  await expect(dialog.getByRole('tab', { name: 'PDF', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('tab', { name: 'Writer' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'New Blank Document', exact: true })).toBeFocused();

  dialog = await openChooser(page);
  await dialog.getByLabel('Document name').fill('Blank geometry');
  await dialog.getByLabel('Page size').selectOption('Custom');
  await dialog.getByLabel('Dimension unit').selectOption('in');
  await dialog.getByLabel('Width (in)', { exact: true }).fill('8');
  await dialog.getByLabel('Height (in)', { exact: true }).fill('10');
  await dialog.getByLabel('Orientation').selectOption('landscape');
  await dialog.getByLabel('Initial pages').fill('0');
  await dialog.getByRole('button', { name: 'Create PDF' }).click();
  await expect(dialog.getByText('Enter a whole number from 1 to 100.')).toBeVisible();
  await dialog.getByLabel('Initial pages').fill('2');
  await dialog.getByRole('tab', { name: 'Writer' }).click();
  await expect(dialog.getByLabel('Document name')).toHaveValue('Untitled document');
  await dialog.getByRole('tab', { name: 'PDF', exact: true }).click();
  await expect(dialog.getByLabel('Width (in)', { exact: true })).toHaveValue('8');
  await dialog.getByRole('button', { name: 'Create PDF' }).dblclick();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();
  const pdf = await PDFDocument.load(await downloadPdfBytes(page));
  expect(pdf.getTitle()).toBe('Blank geometry');
  expect(pdf.getPages().map((sheet) => sheet.getSize())).toEqual([
    { width: 720, height: 576 }, { width: 720, height: 576 },
  ]);
});

test('a cancelled save keeps the active PDF and a confirmed save permits replacement', async ({ page }) => {
  await page.addInitScript(() => {
    window.showSaveFilePicker = async () => { throw new DOMException('Cancelled', 'AbortError'); };
  });
  await page.goto('/');
  let dialog = await openChooser(page);
  await dialog.getByLabel('Document name').fill('Original blank');
  await dialog.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();

  dialog = await openChooser(page, true);
  await dialog.getByLabel('Document name').fill('Replacement');
  await dialog.getByRole('button', { name: 'Create PDF' }).click();
  await expect(dialog.getByText('The current document has unsaved work')).toBeVisible();
  await dialog.getByRole('button', { name: 'Save and create' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/Save cancelled/);
  await expect(dialog.getByLabel('Document name')).toHaveValue('Replacement');

  await page.evaluate(() => {
    window.showSaveFilePicker = async () => {
      const root = await navigator.storage.getDirectory();
      return root.getFileHandle('verified-blank-save.pdf', { create: true });
    };
  });
  await dialog.getByRole('button', { name: 'Create PDF' }).click();
  await dialog.getByRole('button', { name: 'Save and create' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Replacement.pdf', { exact: true }).first()).toBeVisible();
  const saved = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('verified-blank-save.pdf');
    return Array.from(new Uint8Array(await (await handle.getFile()).arrayBuffer()));
  });
  expect((await PDFDocument.load(Uint8Array.from(saved))).getTitle()).toBe('Original blank');
});

test('blank Canvas calibrates a 72 pt run and loads 3D only from the toolbar', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  await page.addInitScript(() => {
    const markers = { webgl: 0 };
    Object.defineProperty(window, 'blankCanvasContexts', { value: markers });
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...options: unknown[]) {
      if (type === 'webgl' || type === 'webgl2') {
        markers.webgl += 1;
        return null;
      }
      return Reflect.apply(original, this, [type, ...options]);
    } as typeof original;
  });
  const requests: string[] = [];
  page.on('request', (request) => {
    if (/\/Cad3DWorkspace(?:\.tsx|-[^/]+\.js)$/.test(new URL(request.url()).pathname)) requests.push(request.url());
  });
  await page.goto('/');
  const dialog = await openChooser(page);
  await dialog.getByRole('tab', { name: 'Canvas / 3D Canvas' }).click();
  await dialog.getByLabel('PDF-backed drawing (legacy annotation / 3D tools)').check();
  await dialog.getByRole('button', { name: 'Create Canvas' }).click();
  const canvas = page.locator('[data-page="1"] canvas').first();
  await expect(canvas).toBeVisible();
  await expect(page.getByTestId('cad-drafting-toolbar')).toHaveCount(0);
  await expect(page.getByTestId('cad-grid-overlay')).toHaveCount(0);
  await expect(page.getByTestId('workspace-3d-canvas-container')).toHaveCount(0);
  expect(requests).toHaveLength(0);

  await page.getByRole('tab', { name: 'Draw' }).click();
  await page.getByRole('button', { name: 'Polyline', exact: true }).click();
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('The new drawing sheet is not visible.');
  const scale = bounds.width / (297 * 72 / 25.4);
  await page.mouse.click(bounds.x + 110, bounds.y + 160);
  await page.mouse.click(bounds.x + 110 + 72 * scale, bounds.y + 160);
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-annotation-type="perimeter-takeoff"]')).toHaveCount(1);

  await openMtoTakeoff(page);
  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('takeoff-inspector-tab').getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  const total = (await readFile(await csv.path(), 'utf8')).trim().split(/\r?\n/).at(-1)?.split(',');
  expect(Number(total?.[3])).toBeCloseTo(25.4, 0);
  expect(total?.[5]).toBe('mm');
  expect(requests).toHaveLength(0);
  expect(await page.evaluate(() => (window as Window & { blankCanvasContexts: { webgl: number } }).blankCanvasContexts.webgl)).toBe(0);

  const open3d = (await engineeringTools(page)).getByRole('button', { name: 'Canvas', exact: true });
  await open3d.click();
  await expect(page.getByTestId('piping-3d-viewer')).toBeVisible();
  await expect.poll(() => requests.length).toBe(1);
  const cadSheet = await openCanvasCadSheet(page);
  await expect(cadSheet.getByTestId('cad-grid-mode-btn')).toHaveText(/ortho/i);
  await expect(cadSheet.getByTestId('cad-grid-overlay')).toBeVisible();
  await cadSheet.getByRole('button', { name: 'Back to Canvas' }).click();
  await page.getByRole('button', { name: 'Back to PDF' }).click();
  await expect(open3d).toBeFocused();
  await expect(page.getByTestId('workspace-3d-canvas-container')).toHaveCount(0);
  const saved = await downloadPdfBytes(page);
  const pdf = await PDFDocument.load(saved);
  expect(pdf.getPageCount()).toBe(1);
  const annotations = pdf.getPage(0).node.Annots()?.asArray() ?? [];
  expect(annotations.map((ref) => pdf.context.lookup(ref, PDFDict).get(PDFName.of('Subtype'))?.toString())).toContain('/PolyLine');

  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await stubNativeFilePickers(reopened);
    await reopened.goto('/');
    const [chooser] = await Promise.all([
      reopened.waitForEvent('filechooser'),
      reopened.getByRole('button', { name: 'Browse Files' }).click(),
    ]);
    await chooser.setFiles({ name: 'saved-canvas.pdf', mimeType: 'application/pdf', buffer: saved });
    await expect(reopened.locator('[data-annotation-type="perimeter-takeoff"]')).toHaveCount(1);
    await expect(reopened.getByTestId('workspace-3d-canvas-container')).toHaveCount(0);
  } finally {
    await fresh.close();
  }
});

test('mobile chooser keeps Canvas creation visible at 390 px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 660 });
  await page.goto('/');
  const dialog = await openChooser(page);
  await dialog.getByRole('tab', { name: 'Canvas / 3D Canvas' }).click();
  await expect(dialog.getByRole('button', { name: 'Create Canvas' })).toBeInViewport();
  await expect(dialog.getByText(/Create a native 2D drawing without a PDF/)).toBeVisible();
  expect(await dialog.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(390);
  await dialog.getByRole('button', { name: 'Create Canvas' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('workspace-3d-canvas-container')).toHaveCount(0);
});

test('standalone native CAD creates, edits, saves and reopens without PDF pages', async ({page,browser})=>{
  await page.setViewportSize({width:1440,height:960});
  await page.goto('/');
  const dialog=await openChooser(page);
  await dialog.getByRole('tab',{name:'Canvas / 3D Canvas'}).click();
  await dialog.getByLabel('Drawing name').fill('Native CAD roundtrip');
  await dialog.getByRole('button',{name:'Create Canvas'}).click();
  const workspace=page.getByRole('region',{name:'Standalone CAD workspace'});
  await expect(workspace).toBeVisible();
  await expect(page.locator('[data-page="1"]')).toHaveCount(0);
  await workspace.getByRole('button',{name:'line',exact:true}).click();
  const canvas=workspace.getByTestId('source-cad-canvas');
  const bounds=await canvas.boundingBox();
  if(!bounds)throw Error('Missing native canvas.');
  await canvas.click({position:{x:bounds.width*.15,y:bounds.height*.15}});
  await canvas.click({position:{x:bounds.width*.3,y:bounds.height*.25}});
  await expect(workspace.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
  const [download]=await Promise.all([page.waitForEvent('download'),workspace.getByRole('button',{name:'Save CAD drawing'}).click()]);
  const bytes=await readFile(await download.path());
  expect(download.suggestedFilename()).toMatch(/[.]v3[.]zip$/);
  const zip=await JSZip.loadAsync(bytes);
  const saved=JSON.parse(await zip.file('engineering-v3/project.json')!.async('text'));
  const metadata=JSON.parse(await zip.file('engineering-v3/standalone-sheet.json')!.async('text'));
  expect(Object.values(saved.regions[0].document.cadEdits)).toHaveLength(1);
  expect(metadata.sheet.calibration.unit).toBe('mm');
  const fresh=await browser.newContext();
  try{
    const reopened=await fresh.newPage();await reopened.goto('/');
    await openEnggTools(reopened);
    await reopened.getByLabel('Open CAD drawing file').setInputFiles({name:'native.v3.zip',mimeType:'application/zip',buffer:bytes});
    await expect(reopened.getByRole('region',{name:'Standalone CAD workspace'})).toBeVisible();
    await expect(reopened.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
    await expect(reopened.locator('[data-page="1"]')).toHaveCount(0);
  }finally{await fresh.close();}
});

test('PDF Open and drop protect an unsaved standalone drawing until explicit discard',async ({page})=>{
  await page.setViewportSize({width:1440,height:960});
  await stubNativeFilePickers(page);
  await page.goto('/');
  const dialog=await openChooser(page);
  await dialog.getByRole('tab',{name:'Canvas / 3D Canvas'}).click();
  await dialog.getByLabel('Drawing name').fill('Keep native drawing');
  await dialog.getByRole('button',{name:'Create Canvas'}).click();
  const workspace=page.getByRole('region',{name:'Standalone CAD workspace'});
  await workspace.getByRole('button',{name:'line',exact:true}).click();
  const canvas=workspace.getByTestId('source-cad-canvas');
  await canvas.click({position:{x:60,y:70}});
  await canvas.click({position:{x:145,y:110}});
  const count=workspace.getByTestId('source-cad-project-count');
  await expect(count).toContainText('1 CAD edit');

  await page.getByRole('tab',{name:'File'}).click();
  let discard=false;
  const confirmations:string[]=[];
  page.on('dialog',async prompt=>{
    confirmations.push(prompt.message());
    if(discard)await prompt.accept();else await prompt.dismiss();
  });
  const openPdf=async (name:string,bytes:Buffer)=>{
    const [picker]=await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button',{name:'Open PDF',exact:true}).click(),
    ]);
    await picker.setFiles({name,mimeType:'application/pdf',buffer:bytes});
  };
  const pdf=await PDFDocument.create();
  pdf.addPage([500,400]);
  const valid=Buffer.from(await pdf.save());
  await openPdf('broken.pdf',Buffer.from('not a PDF'));
  const invalidToast=page.getByRole('alert').filter({hasText:/does not contain a PDF header signature/});
  await expect(invalidToast).toBeVisible();
  await expect(workspace).toBeVisible();
  await expect(count).toContainText('1 CAD edit');
  expect(confirmations).toEqual([]);
  // A sticky admission alert overlaps the top-right save control until dismissed.
  await invalidToast.getByRole('button',{name:'Dismiss notification',exact:true}).click();
  await expect(invalidToast).toHaveCount(0);

  // One blank synthetic PDF encrypted with the test-only password
  // pdfhub-test-password. Cancel is exercised without submitting it.
  const locked=Buffer.from('JVBERi0xLjMKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPDgwNGY3YWQ3Yzg+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9SZXNvdXJjZXMgPDwKPj4KL01lZGlhQm94IFsgMC4wIDAuMCA1MDAgNDAwIF0KL1BhcmVudCAyIDAgUgo+PgplbmRvYmoKNSAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8MThhM2MwMDA0MjZiMGYxZTYwNDkzMzJkNWJiNTM1YzY4OWJhODdlMGNkMGVjMmIwYjRkMGJkOWRhNzBhNTQ4Yz4KL1UgPGJlNzZlYWNhMzIxY2JlN2I2Yjc5YmMyZTk2ODM3MjAyMjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA1OSAwMDAwMCBuIAowMDAwMDAwMTE4IDAwMDAwIG4gCjAwMDAwMDAxNjcgMDAwMDAgbiAKMDAwMDAwMDI2MSAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDYKL1Jvb3QgMyAwIFIKL0luZm8gMSAwIFIKL0lEIFsgPDM3MzgzNjY2NjMzOTMwMzg2MzY0NjQzNDY2MzczOTY1MzEzOTMzNjY2MzM4MzUzMjM0MzA2NDM2MzQzNjM3Mzc+IDwzNzM4MzY2NjYzMzkzMDM4NjM2NDY0MzQ2NjM3Mzk2NTMxMzkzMzY2NjMzODM1MzIzNDMwNjQzNjM0MzYzNzM3PiBdCi9FbmNyeXB0IDUgMCBSCj4+CnN0YXJ0eHJlZgo0NzYKJSVFT0YK','base64');
  await openPdf('locked.pdf',locked);
  const password=page.getByTestId('pdf-password-prompt-dialog');
  await expect(password).toBeVisible();
  await password.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(password).toHaveCount(0);
  await expect(count).toContainText('1 CAD edit');
  expect(confirmations).toEqual([]);

  await openPdf('replacement.pdf',valid);
  await expect.poll(()=>confirmations).toEqual([expect.stringContaining('Discard the current CAD drawing')]);
  await expect(count).toContainText('1 CAD edit');
  const [download]=await Promise.all([page.waitForEvent('download'),workspace.getByRole('button',{name:'Save CAD drawing'}).click()]);
  const saved=await JSZip.loadAsync(await readFile(await download.path()));
  const project=JSON.parse(await saved.file('engineering-v3/project.json')!.async('text'));
  expect(Object.values(project.regions[0].document.cadEdits)).toHaveLength(1);

  discard=true;
  const transfer=await page.evaluateHandle(bytes=>{
    const data=new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)],'dropped.pdf',{type:'application/pdf'}));
    return data;
  },Array.from(valid));
  await workspace.dispatchEvent('dragover',{dataTransfer:transfer});
  await workspace.dispatchEvent('drop',{dataTransfer:transfer});
  await transfer.dispose();
  await expect(page.getByText('dropped.pdf',{exact:true}).first()).toBeVisible();
  await expect(workspace).toHaveCount(0);
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  expect(confirmations).toHaveLength(2);
});

test('native CAD 3D is opt-in and uses existing extrusion controls without changing the 2D drawing',async({page})=>{
  await page.setViewportSize({width:1440,height:960});
  await page.goto('/');
  const dialog=await openChooser(page);
  await dialog.getByRole('tab',{name:'Canvas / 3D Canvas'}).click();
  await dialog.getByRole('button',{name:'Create Canvas'}).click();
  const workspace=page.getByRole('region',{name:'Standalone CAD workspace'});
  await expect(workspace).toBeVisible();
  await expect(page.getByTestId('dock-3d-canvas')).toHaveCount(0);
  await workspace.getByText('Draw shapes',{exact:true}).click();
  await workspace.getByRole('button',{name:'rectangle',exact:true}).click();
  const canvas=workspace.getByTestId('source-cad-canvas');
  const box=await canvas.boundingBox();
  if(!box)throw Error('Missing native drawing canvas.');
  await canvas.click({position:{x:box.width*.15,y:box.height*.15}});
  await canvas.click({position:{x:box.width*.3,y:box.height*.25}});
  await expect(workspace.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
  await workspace.getByRole('button',{name:'Extrude selected profile in 3D'}).click();
  const model=workspace.getByRole('region',{name:'Native CAD extrusion'});
  await expect(model.getByTestId('dock-3d-canvas')).toBeVisible();
  await model.getByTestId('inspector-depth-input').fill('40');
  await expect(model.getByTestId('dock-footer-telemetry')).toContainText('Depth: 40 pt');
  const [download]=await Promise.all([page.waitForEvent('download'),model.getByTestId('inspector-btn-export-obj').click()]);
  expect((await readFile(await download.path(),'utf8')).includes('v ')).toBe(true);
  await model.getByRole('button',{name:'Back to 2D drawing'}).click();
  await expect(model).toHaveCount(0);
  await expect(workspace.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
});
