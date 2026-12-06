import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import { openCanvasAndMto, openEngineeringWorkspaceTools, openEnggTools } from './fixtures/enggTools';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { drawSourceRectangle, expandRegionTools, openPortRegion } from './fixtures/sourceRegionSelection';

const manifest = JSON.parse(await readFile(new URL('../benchmarks/docplane-r01/expected.json', import.meta.url), 'utf8')) as {
  pageSizePt: [number, number];
  pdfSha256: string;
  pages: Array<{ page: number; regions: Array<{ id: string; boxPt: [number, number, number, number] }> }>;
};

const fixturePath = /\/benchmarks\/docplane-benchmark-r01\.pdf$/;
const benchmarkButton = (page: Page) => page.getByRole('button', { name: 'Open benchmark PDF', exact: true });

async function launch(page: Page) {
  await page.goto('./');
  const [response] = await Promise.all([
    page.waitForResponse(r => fixturePath.test(r.url()) && r.ok()), benchmarkButton(page).click(),
  ]);
  await expect(page.getByRole('textbox', { name: 'Page 1 of 8' })).toBeVisible();
  return response.body();
}

async function crop(page: Page, sequence: number, id: string) {
  const entry = manifest.pages.find(p => p.page === sequence)?.regions.find(r => r.id === id);
  if (!entry) throw new Error('Unknown region ' + id);
  const overlay = page.getByTestId('guided-crop-page-' + sequence);
  await overlay.scrollIntoViewIfNeeded();
  const box = (await overlay.boundingBox())!;
  const [x, y, w, h] = entry.boxPt;
  const [docW, docH] = manifest.pageSizePt;
  const from = { x: box.x + box.width * x / docW, y: box.y + box.height * y / docH };
  await expect.poll(() => overlay.evaluate((el, pt) => el.contains(document.elementFromPoint(pt.x, pt.y)), from)).toBe(true);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + box.width * w / docW, from.y + box.height * h / docH, { steps: 8 });
  await page.mouse.up();
}

test('benchmark PDF is lazy, opens in-app, and matches the pinned eight-page sample', async ({ page }) => {
  let pdfRequests = 0;
  let pickerRequests = 0;
  page.on('request', req => { if (fixturePath.test(req.url())) pdfRequests++; });
  page.on('filechooser', () => { pickerRequests++; });
  await page.goto('./');
  const trigger = benchmarkButton(page);
  await expect(trigger).toBeVisible();
  await expect(trigger.locator('svg[aria-hidden=true]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Try Sample PDF' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try Source Regions sample' })).toBeVisible();
  expect(pdfRequests).toBe(0);
  const [response] = await Promise.all([page.waitForResponse(r => fixturePath.test(r.url())), trigger.press('Enter')]);
  expect(response.ok()).toBe(true);
  const bytes = await response.body();
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(manifest.pdfSha256);
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(8);
  await expect(page.getByRole('region', { name: 'Normal PDF' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Page 1 of 8' })).toBeVisible();
  expect(pdfRequests).toBe(1);
  expect(pickerRequests).toBe(0);
});

test('short touch-width landing allows a clean retry after a failed benchmark request', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 580 });
  await page.route(fixturePath, route => route.fulfill({ status: 503, body: 'temporarily unavailable' }), { times: 1 });
  await page.goto('./');
  await benchmarkButton(page).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not fetch the benchmark PDF (HTTP 503). Try again.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Open a PDF to get started' })).toBeVisible();
  await benchmarkButton(page).click();
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Open a PDF to get started' })).toHaveCount(0);
});

test('the mixed benchmark routes Canvas, real OCR, and an editable table without changing the PDF bytes', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1536, height: 1030 });
  await stubNativeFilePickers(page);
  const input = await launch(page);
  const index = page.getByRole('textbox', { name: /Page \d+ of 8/ });
  await index.fill('8');
  await index.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Page 8 of 8' })).toBeVisible();
  const tools = await openEnggTools(page);
  await tools.getByRole('button', { name: 'Convert to Canvas', exact: true }).click();
  await crop(page, 8, 'MIX-CANVAS');
  const canvasReview = page.getByRole('region', { name: 'Review Canvas region' });
  await canvasReview.getByRole('combobox', { name: 'Drawing type' }).selectOption('schematic');
  await canvasReview.getByRole('button', { name: 'Open editable Canvas' }).click();
  const editable = page.getByRole('region', { name: 'Editable Canvas', exact: true });
  await expect(editable.getByTestId('v3-engine-used')).toContainText('schematic-v3');
  await editable.getByRole('button', { name: 'Back to PDF', exact: true }).click();

  const ocrButton = tools.getByRole('button', { name: 'Region based OCR', exact: true });
  await ocrButton.click();
  await crop(page, 8, 'MIX-OCR');
  const reading = page.getByRole('region', { name: 'Region based OCR workspace' });
  await reading.getByRole('button', { name: 'Read this area' }).click();
  await expect(reading.getByText(/PS-0040/).first()).toBeVisible({ timeout: 50_000 });
  await expect(reading.getByText(/6\.2 h/).first()).toBeVisible();
  await reading.getByRole('button', { name: 'Back to PDF', exact: true }).click();

  await ocrButton.click();
  await crop(page, 8, 'MIX-TABLE');
  await reading.getByRole('radio', { name: 'Ruled table' }).click();
  await reading.getByRole('button', { name: 'Read this area' }).click();
  const draft = reading.getByRole('table', { name: 'Region table candidates' });
  await expect(draft.locator('tr')).toHaveCount(4, { timeout: 45_000 });
  await expect(draft).toContainText('MT-002');
  await reading.getByRole('button', { name: 'Insert Table', exact: true }).click();
  await expect(reading.getByRole('status').filter({ hasText: 'Table inserted into Writer' })).toBeVisible();
  await reading.getByRole('button', { name: 'Back to PDF', exact: true }).click();

  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Save Project', exact: true }).click(),
  ]);
  const projectBytes = await readFile((await download.path())!);
  const project = await JSZip.loadAsync(projectBytes);
  expect(await project.file('original.pdf')!.async('nodebuffer')).toEqual(input);
  const engineering = JSON.parse(await project.file('engineering.json')!.async('text'));
  expect(engineering.regions).toMatchObject([{ pageNumber: 8 }]);
  const elements = JSON.parse(await project.file('writer-elements.json')!.async('text'));
  const model = elements.find((e: { type: string }) => e.type === 'tableBox');
  expect(model.tableData.columns).toHaveLength(4);
  expect(model.tableData.rows).toHaveLength(4);
  expect(model.tableData.rows[2].cells.map((cell: { text: string }) => cell.text))
    .toEqual(['Flange', '01', '0.0040', 'MT-002']);
  const cleanContext = await browser.newContext({ viewport: { width: 1536, height: 1030 } });
  try {
    const reopened = await cleanContext.newPage();
    await stubNativeFilePickers(reopened);
    await reopened.goto('./');
    await reopened.getByRole('tab', { name: 'Write', exact: true }).click();
    await reopened.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name: 'benchmark-mixed.pdfhub.zip', mimeType: 'application/zip', buffer: projectBytes,
    });
    await expect(reopened.getByRole('textbox', { name: /Page \d+ of 8/ })).toBeVisible();
    const [reSaved] = await Promise.all([
      reopened.waitForEvent('download'), reopened.getByRole('button', { name: 'Save Project', exact: true }).click(),
    ]);
    const reopenedZip = await JSZip.loadAsync(await readFile((await reSaved.path())!));
    expect(await reopenedZip.file('original.pdf')!.async('nodebuffer')).toEqual(input);
    expect(JSON.parse(await reopenedZip.file('writer-elements.json')!.async('text')))
      .toContainEqual(expect.objectContaining({ type: 'tableBox', tableData: model.tableData }));
    await (await openEngineeringWorkspaceTools(reopened)).getByRole('button', { name: 'Open Canvas & MTO', exact: true }).click();
    await reopened.getByRole('button', { name: 'Source Regions', exact: true }).click();
    const sourcePage = reopened.getByRole('spinbutton', { name: 'Source page' });
    await sourcePage.fill('8');
    await sourcePage.press('Enter');
    await expect(reopened.getByRole('button', { name: 'Page 8 crop', exact: true })).toBeVisible();
  } finally { await cleanContext.close(); }
});

test('confirmed R01 section shows exact outline radii',async({page})=>{
  await page.setViewportSize({width:1536,height:1030});
  await launch(page);
  const index=page.getByRole('textbox',{name:/Page \d+ of 8/}); await index.fill('5'); await index.press('Enter');
  await openCanvasAndMto(page);
  const port=page.getByTestId('pdf-vector-port-panel');
  await port.getByRole('button',{name:'CAD Shapes',exact:true}).click();
  const pane=await openPortRegion(page,port);
  const source=pane.getByRole('spinbutton',{name:'Source page'});
  await source.fill('5'); await source.press('Enter');
  await drawSourceRectangle(page,pane,[575,219,776,380],manifest.pageSizePt);
  await pane.getByRole('combobox',{name:'View',exact:true}).selectOption('section');
  await pane.getByRole('combobox',{name:'Purpose',exact:true}).selectOption('piping');
  await expandRegionTools(pane,'Region options');
  await pane.getByRole('checkbox',{name:/drawing identifies/}).check();
  await pane.getByRole('button',{name:'Save & open in Canvas V3',exact:true}).click();
  const result=page.getByRole('region',{name:'Pipe cross-section results'});
  await expect(result).toContainText('Outer radius 48.000 pt');
  await expect(result).toContainText('Inner radius 39.000 pt');
});
