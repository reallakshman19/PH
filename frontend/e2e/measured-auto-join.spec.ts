import { openCanvasPdfTools } from './fixtures/enggTools';
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('Measured Auto Join requires actual XYZ, measures the inclusive 25 mm gap, and records only checked review links', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1050 });
  await stubNativeFilePickers(page);
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([500, 400]);
  sheet.drawLine({ start: { x: 40, y: 260 }, end: { x: 150, y: 260 }, color: rgb(0, 0, 0), thickness: 2 });
  await page.goto('./');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name:'Browse Files' }).click()]);
  await chooser.setFiles({ name: 'review-host.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await openCanvasPdfTools(page);
  const takeoff = page.getByTestId('pdf-vector-port-panel');
  await takeoff.getByRole('button', { name:'Pipe Runs', exact: true }).click();
  await takeoff.getByTestId('port-page-vectors-btn').click();
  const canvas = page.getByTestId('workspace-3d-canvas-container');
  await canvas.getByRole('button', { name: 'Auto Join', exact: true }).click();
  await expect(canvas.getByLabel('Sheet tolerance in millimetres')).toHaveValue('6');
  await canvas.getByRole('button', { name: 'Measured · XYZ' }).click();
  const panel = canvas.getByRole('region', { name: 'Measured Auto Join' });
  const file = panel.getByLabel('Model XYZ JSON');
  const data = {
    schema: 'pdfhub-measured-joins-v1', basis: 'model-xyz', units: 'mm',
    coordinateFrame: 'Plant Grid', modelRevision: 'R6',
    runs: [
      { id: 'A', line: 'P01', boreMm: 80, ends: ['protected', 'open'], points: [[25,0,0], [100,0,100]] },
      { id: 'B', line: 'P01', boreMm: 80, ends: ['open', 'protected'], points: [[115,0,120], [190,0,220]] },
      { id: 'C', line: 'P01', boreMm: 80, ends: ['open', 'protected'], points: [[100,0,180], [190,0,180]] },
    ],
    protectedPoints: [],
  };
  const bytes = Buffer.from(JSON.stringify(data, null, 2));
  await file.setInputFiles({name: 'missing-z.json', mimeType: 'application/json', buffer: Buffer.from(bytes.toString().replace('120','null'))});
  await expect(panel.getByRole('alert')).toContainText('Missing elevation is not zero');
  await file.setInputFiles({name: 'plant-grid.json', mimeType: 'application/json', buffer: bytes});
  await expect(panel).toContainText('Frame: Plant Grid');
  const preview = panel.getByRole('button', { name: 'Preview measured joins' });
  await expect(preview).toBeDisabled();
  await panel.getByRole('checkbox', { name: /I checked that these are actual model coordinates/ }).check();
  const tolerance = panel.getByLabel('Model tolerance in millimetres');
  await expect(tolerance).toHaveValue('25');
  await tolerance.fill('25.001');
  await expect(preview).toBeDisabled();
  await tolerance.fill('24.999');
  await preview.click();
  await expect(panel).toContainText('No eligible gaps');
  await tolerance.fill('25');
  await preview.click();
  await expect(panel).toContainText('1 ready; 0 held');
  await expect(panel).toContainText('25.000000');
  await expect(panel).toContainText('B start: [115, 0, 120]');
  const record = panel.getByRole('button', {name:'Record checked joins'});
  await expect(record).toBeDisabled();
  await panel.getByLabel('Select measured join 1').check();
  await record.click();
  await expect(panel).toContainText('1 measured joins recorded');
  const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', {name:'Download join review'}).click()]);
  expect(download.suggestedFilename()).toBe('measured-join-review.json');
  const path = await download.path();
  if (!path) throw new Error('Receipt download is unavailable');
  const receipt = JSON.parse(await readFile(path, 'utf8'));
  expect(receipt).toMatchObject({
    reviewOnly: true, units: 'mm', modelRevision: 'R6', coordinateFrame: 'Plant Grid',
    sourceSha256: createHash('sha256').update(bytes).digest('hex'),
    joins: [{ a: { runId: 'A', end:'end', xyzMm: [100,0,100] },
      b: { runId: 'B', end:'start', xyzMm: [115,0,120] }, gapMm: 25, toleranceMm: 25 }],
  });
  await panel.getByRole('button', {name:'Undo measured batch'}).click();
  await expect(panel).toContainText('0 measured joins recorded');
  await expect(panel.getByRole('button', {name:'Download join review'})).toBeDisabled();
  await canvas.getByRole('button', { name: 'NTS · sheet' }).click();
  await expect(canvas.getByLabel('Sheet tolerance in millimetres')).toHaveValue('6');
});
