import { engineeringTools, openCanvasPdfTools, openMtoTakeoff } from './fixtures/enggTools';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const canvas = (page: Page) => page.getByTestId('workspace-3d-canvas-container');
const panel = (page: Page) => canvas(page).getByRole('region', { name: 'NTS Auto Join' });

test('NTS Auto Join uses the PDF sheet gap, supports batch undo, and restores review-only joins from ZIP', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 1050 });
  await stubNativeFilePickers(page);
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([500, 400]);
  for (const [left, right] of [[40, 150], [170, 270]]) {
    sheet.drawLine({ start: { x: left, y: 260 }, end: { x: right, y: 260 }, color: rgb(0, 0, 0), thickness: 2 });
  }
  await page.goto('./');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name:'Browse Files' }).click()]);
  const original = Buffer.from(await pdf.save());
  await chooser.setFiles({ name: 'nts-join.pdf', mimeType: 'application/pdf', buffer: original });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await openCanvasPdfTools(page);
  const takeoff = page.getByTestId('pdf-vector-port-panel');
  await takeoff.getByRole('button', { name:'Pipe Runs', exact: true }).click();
  await takeoff.getByTestId('port-page-vectors-btn').click();
  await expect(canvas(page)).toBeVisible();
  await page.getByRole('button', { name: 'Back to PDF', exact: true }).click();
  const mto=(await openMtoTakeoff(page)).getByTestId('takeoff-inspector-tab');
  await expect(mto.getByTestId('engineering-object-count')).toHaveText('2 Canvas/MTO objects');
  await expect(page.getByRole('region',{name:'Normal PDF'}).locator('[data-annotation-type]')).toHaveCount(0);
  await (await engineeringTools(page)).getByRole('button', { name: 'Canvas', exact: true }).click();
  const workspace=page.getByRole('region',{name:'Canvas V3 workspace',exact:true});
  await workspace.locator('summary').filter({hasText:/^Branches \& exports$/}).click();
  const branches=workspace.getByTestId('takeoff-inspector-tab').filter({visible:true});
  await branches.getByTestId('tab-branches').click();
  for (let i=0;i<2;i++) {
    const edit=branches.getByTestId(/^edit-branch-btn-/).nth(i);
    const row=edit.locator('xpath=ancestor::tr');
    await row.getByRole('cell').first().dblclick();
    const tag=row.getByTestId(/^branch-edit-branchName-/);
    await tag.fill('NTS-P-101');
    await tag.press('Enter');
    await expect(row.getByRole('cell').first()).toHaveText('NTS-P-101');
    await row.getByRole('cell').nth(2).dblclick();
    const bore=row.getByTestId(/^branch-edit-boreMm-/);
    await bore.fill('80');
    await bore.press('Enter');
    await expect(row.getByRole('cell').nth(2)).toHaveText('80 mm');
  }
  await workspace.locator('summary').filter({hasText:/^Branches \& exports$/}).click();
  await canvas(page).getByRole('button', { name: 'Auto Join', exact: true }).click();
  const feature = panel(page), tolerance = feature.getByLabel('Sheet tolerance in millimetres');
  await expect(tolerance).toHaveValue('6');
  await tolerance.fill('0');
  const preview = feature.getByRole('button', { name: 'Preview joins' });
  await expect(preview).toBeDisabled();
  await tolerance.fill('6');
  await preview.click();
  await expect(feature).toContainText('No eligible gaps');
  await tolerance.fill('7.1');
  await preview.click();
  await expect(feature).toContainText('1 ready; 0 held');
  await expect(feature.getByTestId('nts-join-candidate')).toContainText('7.056 mm');
  await feature.getByRole('button', { name: 'Highlight 1' }).click();
  await expect(canvas(page).getByTestId('nts-join-highlight')).toHaveCount(1);
  const apply = async () => {
    await feature.getByRole('checkbox', { name: 'Select join 1', exact: true }).check();
    await feature.getByRole('button', { name: 'Apply checked', exact: true }).click();
  };
  await apply();
  await expect(canvas(page).getByTestId('nts-join-overlay')).toHaveCount(1);
  await feature.getByRole('button', { name: 'Undo join batch' }).click();
  await expect(canvas(page).getByTestId('nts-join-overlay')).toHaveCount(0);
  await preview.click();
  await apply();
  await feature.getByRole('button', { name: 'Go to Save Project' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name:'Save Project', exact: true }).click()]);
  const archive = await readFile(await download.path());
  const zip = await JSZip.loadAsync(archive);
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('text'));
  expect(manifest.ntsJoinProject.basis).toBe('pdf-sheet-only');
  expect(manifest.ntsJoinProject.joins).toHaveLength(1);
  expect(manifest.ntsJoinProject.joins[0]).toMatchObject({geometryBasis:'canvas-mto',sheetToleranceMm:7.1});
  const geometry=JSON.parse(await zip.file('engineering.json')!.async('text'));
  expect(geometry.objects.map((o:{data:{points:number[]}})=>o.data.points)).toEqual([[40,140,150,140],[170,140,270,140]]);
  expect(Buffer.from(await zip.file('original.pdf')!.async('uint8array'))).toEqual(original);
  const packagedPdf = await PDFDocument.load(await zip.file('original.pdf')!.async('uint8array'));
  expect(packagedPdf.getPage(0).node.Annots()?.size() ?? 0).toBe(0); // Review evidence is separate from the packaged PDF.

  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  try {
    const opened = await context.newPage();
    await stubNativeFilePickers(opened);
    await opened.goto('./');
    await opened.getByRole('tab', { name: 'Write', exact: true }).click();
    await opened.getByLabel('Import editable Writer project or PDF')
      .setInputFiles({ name:'nts-review.pdfhub.zip', mimeType:'application/zip', buffer:archive });
    await expect(opened.locator('[data-page="1"] canvas').first()).toBeVisible();
    await (await engineeringTools(opened)).getByRole('button', { name: 'Canvas', exact: true }).click();
    await canvas(opened).getByRole('button', { name: 'Auto Join', exact:true }).click();
    await expect(panel(opened)).toContainText('1 review join on this page');
    await expect(panel(opened).getByRole('img', { name: 'NTS linked endpoints on the sheet' })).toBeVisible();
    await expect(canvas(opened).getByTestId('nts-join-overlay')).toHaveCount(1); // Uses the two separately restored Canvas runs.
  } finally {
    await context.close();
  }
});
