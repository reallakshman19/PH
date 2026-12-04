import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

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
  const toolbar = page.getByRole('toolbar', { name: 'CAD & Scale' });
  await expect(toolbar.getByText('ortho', { exact: true })).toBeVisible();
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

  await page.getByTitle('Takeoff', { exact: true }).click();
  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('takeoff-inspector-tab').getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  const total = (await readFile(await csv.path(), 'utf8')).trim().split(/\r?\n/).at(-1)?.split(',');
  expect(Number(total?.[3])).toBeCloseTo(25.4, 0);
  expect(total?.[5]).toBe('mm');
  expect(requests).toHaveLength(0);
  expect(await page.evaluate(() => (window as Window & { blankCanvasContexts: { webgl: number } }).blankCanvasContexts.webgl)).toBe(0);

  const open3d = toolbar.getByRole('button', { name: '3D Canvas' });
  await open3d.click();
  await expect(page.getByTestId('piping-3d-viewer')).toBeVisible();
  await expect.poll(() => requests.length).toBe(1);
  await page.getByRole('button', { name: 'Return to 2D' }).click();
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
  const saved=JSON.parse(bytes.toString('utf8'));
  expect(saved.format).toBe('pdfhub-cad');
  expect(saved.entities).toHaveLength(1);
  expect(saved.entities[0].native).toBeTruthy();
  expect(saved.sheet.calibration.unit).toBe('mm');
  const fresh=await browser.newContext();
  try{
    const reopened=await fresh.newPage();await reopened.goto('/');
    await reopened.getByLabel('Open CAD drawing file').setInputFiles({name:'native.pdfhub.cad.json',mimeType:'application/json',buffer:bytes});
    await expect(reopened.getByRole('region',{name:'Standalone CAD workspace'})).toBeVisible();
    await expect(reopened.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
    await expect(reopened.locator('[data-page="1"]')).toHaveCount(0);
  }finally{await fresh.close();}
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
