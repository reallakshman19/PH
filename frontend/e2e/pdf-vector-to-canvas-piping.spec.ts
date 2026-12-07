import { openCanvasPdfTools, openMtoTakeoff } from './fixtures/enggTools';
import { expandRegionTools, drawSourceRectangle, openPortRegion } from './fixtures/sourceRegionSelection';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('Layer 1-4 PDF Vector-to-Canvas Porting, Region Capture, Polyline Split/Edit, and 3D Volumetric Piping in Chromium', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Browse Files' }).waitFor({ state: 'visible' });

  // 1. Construct a real vector piping PDF with an L-shaped run, branch tag, and an outside distractor
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const p1 = pdfDoc.addPage([500, 400]);

  // View space: (60,150)->(220,150)->(220,250)
  p1.drawLine({
    start: { x: 60, y: 250 },
    end: { x: 220, y: 250 },
    thickness: 2.5,
    color: rgb(0, 0.35, 0.85),
  });
  p1.drawLine({
    start: { x: 220, y: 250 },
    end: { x: 220, y: 150 },
    thickness: 2.5,
    color: rgb(0, 0.35, 0.85),
  });
  p1.drawText('4"-P-202-CS', {
    x: 105,
    y: 262,
    size: 11,
    font,
  });

  // Separate distractor line outside ROI region
  p1.drawLine({
    start: { x: 350, y: 60 },
    end: { x: 440, y: 60 },
    thickness: 1.5,
    color: rgb(0.2, 0.2, 0.2),
  });

  const pdfBytes = await pdfDoc.save();

  // 2. Open the vector PDF in DocCraft
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({
    name: 'piping-iso-l1-l4.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(pdfBytes),
  });
  await expect(page.locator('[data-page="1"]')).toBeVisible({ timeout: 15_000 });

  // 3. Open Takeoff and capture the region around the L-pipe.
  await openCanvasPdfTools(page);
  await expect(page.getByTestId('pdf-vector-port-panel')).toBeVisible({ timeout: 10_000 });

  const takeoff = page.getByTestId('pdf-vector-port-panel');
  await takeoff.getByRole('button', { name: 'Pipe Runs', exact: true }).click();
  const regions=await openPortRegion(page,takeoff);
  await expandRegionTools(regions, 'More canvas tools');
  await regions.getByLabel('Canvas output').selectOption('pipeAnnotations');
  await drawSourceRectangle(page,regions,[30,100,260,290]);
  await expandRegionTools(regions, 'More canvas tools');
  await regions.getByRole('button',{name:'Port selection/region'}).click();

  await expect(page.getByTestId('vector-port-status')).toContainText('Ported region: 1 polylines, 0 lines', {
    timeout: 10_000,
  });

  // A committed Pipe Runs port automatically opens the scoped Canvas.
  const canvas = page.getByTestId('workspace-3d-canvas-container');
  await expect(canvas).toBeVisible({ timeout: 10_000 });
  const viewer = canvas.getByTestId('piping-3d-viewer');
  await expect(viewer).toBeVisible();
  await viewer.getByTestId('piping-mode-volumetric').click();
  await expect(viewer.getByTestId('piping-btn-export-3dpdf')).toBeEnabled();

  // Return to 2D and test Layer 4 CAD Properties + Split Run
  await page.getByRole('button', { name: /back to pdf/i }).click();
  await expect(page.locator('[data-annotation-type="perimeter-takeoff"]')).toHaveCount(0);
  const mto=(await openMtoTakeoff(page)).getByTestId('takeoff-inspector-tab');
  const row=mto.getByRole('checkbox',{name:/^Select .*P-202-CS/});
  const checkedCsv=mto.getByRole('button',{name:'Export checked rows as CSV',exact:true});
  await expect(checkedCsv).toBeDisabled();
  await row.check();
  const [csvDownload]=await Promise.all([page.waitForEvent('download'),checkedCsv.click()]);
  const csv=(await readFile((await csvDownload.path())!,'utf8')).trim().split(/\r?\n/);
  expect(csv).toEqual([
    'Type,Label / Description,Count,Total Length,Total Area,Unit,Pages',
    'perimeter-takeoff,"4""-P-202-CS",1,9172.22,-,mm,1',
    '',
    'TOTAL,All Annotations,1,9172.22,-,mm,',
  ]);
  await mto.getByRole('button',{name:'Load checked to 3D Canvas',exact:true}).click();
  await expect(viewer.getByText('(3 nodes)',{exact:true})).toBeVisible();
  await expect(canvas.getByRole('button',{name:'Pipe Runs · Loaded Geometry',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await openMtoTakeoff(page);
  await row.check();
  await mto.getByRole('button',{name:'Publish checked geometry…'}).click();
  await mto.getByRole('button',{name:'Confirm Publish to PDF'}).click();
  await expect(page.locator('[data-annotation-type="perimeter-takeoff"]')).toHaveCount(1);

  // Switch Inspector to Properties tab (annotation was auto-selected by addManyAnnotations)
  await page.getByTitle('Properties').click();
  await expect(page.getByTestId('inspector-cad-pipe-section')).toBeVisible();
  await expect(page.getByLabel('Branch / Line Tag')).toHaveValue('4"-P-202-CS');

  // Split L-pipe at Vertex #2 into 2 separate pipe legs (-A and -B)
  await page.getByTestId('split-polyline-btn').click();
  await expect(page.locator('[data-annotation-type="perimeter-takeoff"]')).toHaveCount(2);

  expect(consoleErrors).toHaveLength(0);
});
