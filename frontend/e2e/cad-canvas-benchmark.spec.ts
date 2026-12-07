import { engineeringTools, openCanvasPdfTools, openCanvasWorkspace, openMtoTakeoff } from './fixtures/enggTools';
import { expandRegionTools, drawSourceRectangle, openPortRegion } from './fixtures/sourceRegionSelection';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const fixture = new URL('./fixtures/cad-canvas-basis-r01.pdf', import.meta.url);
const fixtureSha256 = '09abbe77cf24015c4ca92e23c6815d1f2519b236b6bb9da87fbfc1f610db5abe';
const pdfVertices = [60, 250, 132, 250, 132, 214];
const canvasVertices = [60, 150, 132, 150, 132, 186];

async function record(
  testInfo: TestInfo,
  check: string,
  expected: unknown,
  observed: unknown,
  unit: string,
) {
  const status = isDeepStrictEqual(observed, expected) ? 'PASS' : 'FAIL';
  await testInfo.attach('cad-canvas-check', {
    contentType: 'application/json',
    body: JSON.stringify({ fixture: 'R01', check, unit, expected, observed, status }),
  });
  expect(observed, check).toEqual(expected);
}

async function fixtureBytes() {
  const bytes = await readFile(fixture);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(fixtureSha256);
  return bytes;
}

async function openFixture(page: Page, bytes: Buffer, name = 'cad-canvas-basis-r01.pdf') {
  await stubNativeFilePickers(page);
  await page.goto('/');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name, mimeType: 'application/pdf', buffer: bytes });
  await expect(page.locator('[data-page="1"]')).toBeVisible();
}

async function openPdfPort(page: Page) {
  await openCanvasPdfTools(page);
  const takeoff = page.getByTestId('takeoff-inspector-tab');
  await takeoff.getByRole('checkbox', { name: 'Copy PDF text labels (2D only)', exact: true }).uncheck();
  return takeoff;
}

const canvasButton = (page: Page) =>
  page.getByRole('group', { name: 'Engineering tools' }).getByRole('button', { name: 'Canvas', exact: true });

async function watch3DModule(page: Page) {
  const source = 'src/components/cad/Cad3DWorkspace.tsx';
  let modulePath = source;
  if (process.env.CAD_CANVAS_BENCHMARK === '1') {
    const manifest = JSON.parse(await readFile(new URL('../dist/.vite/manifest.json', import.meta.url), 'utf8')) as
      Record<string, { file: string; isDynamicEntry?: boolean }>;
    expect(manifest[source]?.isDynamicEntry).toBe(true);
    modulePath = manifest[source].file;
  }
  const matches = (url: URL) => url.pathname.endsWith(`/${modulePath}`);
  const requests: string[] = [];
  page.on('request', (request) => {
    if (matches(new URL(request.url()))) requests.push(request.url());
  });
  return { matches, requests };
}

async function watchCanvasContexts(page: Page) {
  await page.addInitScript(() => {
    const contexts = { webgl: 0, software: 0, outsideWorkspace: 0 };
    Object.defineProperty(window, 'cadCanvasBenchmarkContexts', { value: contexts });
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...options: unknown[]) {
      const webgl = type === 'webgl' || type === 'webgl2';
      const software = type === '2d' && this.dataset.testid === 'piping-volumetric-canvas';
      if ((webgl || software) && (!this.isConnected || !this.closest('[data-testid="workspace-3d-canvas-container"]'))) {
        contexts.outsideWorkspace += 1;
      }
      if (webgl) {
        contexts.webgl += 1;
        return null;
      }
      if (software) contexts.software += 1;
      return Reflect.apply(getContext, this, [type, ...options]);
    } as typeof getContext;
  });
  return () => page.evaluate(() => (window as Window & {
    cadCanvasBenchmarkContexts: { webgl: number; software: number; outsideWorkspace: number };
  }).cadCanvasBenchmarkContexts);
}

async function portRegion(
  page: Page,
  mode: 'Pipe Runs' | 'CAD Shapes',
  [x1, y1, x2, y2]: [number, number, number, number],
  status: RegExp,
  [width, height] = [500, 400],
) {
  const takeoff = await openPdfPort(page);
  await takeoff.getByRole('button', { name: mode, exact: true }).click();
  if (mode === 'CAD Shapes') await takeoff.getByRole('checkbox', { name: 'Convert to editable Canvas objects' }).check();
  const regions=await openPortRegion(page,takeoff);
  await drawSourceRectangle(page,regions,[x1,y1,x2,y2],[width,height]);
  await expandRegionTools(regions, 'More canvas tools');
  if(mode==='Pipe Runs')await regions.getByLabel('Canvas output').selectOption('pipeAnnotations');
  await regions.getByRole('button',{name:'Port selection/region'}).click();
  await expect(takeoff.getByTestId('vector-port-status')).toHaveText(status);
  const canvas = page.getByTestId('workspace-3d-canvas-container');
  if (mode === 'Pipe Runs') {
    await expect(canvas.getByRole('button', { name: 'Pipe Runs · Loaded Geometry' })).toHaveAttribute('aria-pressed', 'true');
    await expect(canvas.getByTestId('piping-3d-viewer')).toBeVisible();
  } else {
    await expect(canvas.getByRole('button', { name: 'CAD Shapes' })).toHaveAttribute('aria-pressed', 'true');
    await expect(canvas.getByRole('img', { name: 'CAD outlines from page 1' })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Back to PDF', exact: true }).click();
}

async function downloadBytes(page: Page, trigger: () => Promise<void>) {
  const [download] = await Promise.all([page.waitForEvent('download'), trigger()]);
  return readFile(await download.path());
}

async function takeoffCsv(page: Page, takeoff: Locator) {
  return (await downloadBytes(page, () =>
    takeoff.getByRole('button', { name: 'Export CSV', exact: true }).click(),
  )).toString('utf8');
}

async function viewSheet(page: Page, takeoff: Locator, number: number) {
  const input = page.locator('input[inputmode="numeric"][aria-label^="Page "]').first();
  await input.fill(String(number));
  await input.press('Enter');
  await expect(takeoff.getByRole('button', { name: `Page ${number}`, exact: true })).toBeVisible();
}

function orderedVertices(values: number[], source: number[]) {
  const rounded = values.map((value) => Math.round(value * 100) / 100);
  if (rounded[0] === source[0] && rounded[1] === source[1]) return rounded;
  const reversed: number[] = [];
  for (let i = rounded.length - 2; i >= 0; i -= 2) reversed.push(rounded[i], rounded[i + 1]);
  return reversed;
}

async function visiblePipeVertices(page: Page) {
  const points = await page.locator('[data-annotation-type="perimeter-takeoff"] polyline').first().getAttribute('points');
  expect(points).toBeTruthy();
  return points!.trim().split(/[ ,]+/).map(Number);
}

async function nativeAnnotations(page: Page) {
  const bytes = await downloadBytes(page, () => page.keyboard.press('Control+s'));
  const pdf = await PDFDocument.load(bytes);
  const pdfPage = pdf.getPage(0);
  const annotations = pdfPage.node.Annots()?.asArray() ?? [];
  return annotations.map((entry) => pdf.context.lookup(entry, PDFDict));
}

function getNumbers(dictionary: PDFDict, key: string) {
  return dictionary.lookup(PDFName.of(key), PDFArray).asArray().map((item) => (item as PDFNumber).asNumber());
}

test('R01 porting selects the correct 3D Canvas view and preserves editable CAD output', async ({ browser, page }, testInfo) => {
  const cadModule = await watch3DModule(page);
  const contexts = await watchCanvasContexts(page);
  const pdfStarted = performance.now();
  await openFixture(page, await fixtureBytes());
  const pdfOpenMs = performance.now() - pdfStarted;
  await expect(page.getByTestId('workspace-3d-canvas-container')).toHaveCount(0);
  await record(testInfo, 'module requests before opening Canvas', 0, cadModule.requests.length, 'requests');
  await record(testInfo, 'WebGL attempts before opening Canvas', 0, (await contexts()).webgl, 'contexts');
  const portStarted = performance.now();
  await portRegion(page, 'Pipe Runs', [46, 122, 179, 199], /^Ported region: 1 polylines, 0 lines, 0 rects/);
  await portRegion(page, 'CAD Shapes', [280, 122, 414, 199], /^Ported region: 0 polylines, 0 lines, 1 rects/);
  const regionPortMs = performance.now() - portStarted;

  expect(await nativeAnnotations(page)).toHaveLength(0);
  const takeoff = (await openMtoTakeoff(page)).getByTestId('takeoff-inspector-tab');
  for (const check of await takeoff.getByRole('checkbox',{name:/^Select /}).all()) {
    if (await check.isEnabled()) await check.check();
  }
  await takeoff.getByRole('button',{name:'Publish checked geometry…'}).click();
  await takeoff.getByRole('button',{name:'Confirm Publish to PDF'}).click();
  await expect(takeoff).toContainText('Selected items published to PDF.');
  await record(testInfo, 'sheet 01 canvas vertices', canvasVertices, orderedVertices(await visiblePipeVertices(page), canvasVertices), 'pt');
  await record(testInfo, 'sheet 01 exported takeoff total',
    'TOTAL,All Annotations,2,3810.00,3225800.00,mm,',
    (await takeoffCsv(page, takeoff)).trimEnd().split(/\r?\n/).at(-1), 'mm and mm²');

  const annotations = await nativeAnnotations(page);
  const subtype = (annotation: PDFDict) => annotation.get(PDFName.of('Subtype'))?.toString();
  await record(testInfo, 'sheet 01 saved native annotations', ['/PolyLine', '/Square'], annotations.map(subtype).sort(), 'subtype');
  const pipe = annotations.find((annotation) => subtype(annotation) === '/PolyLine')!;
  const square = annotations.find((annotation) => subtype(annotation) === '/Square')!;
  await record(testInfo, 'sheet 01 saved /Vertices', pdfVertices, orderedVertices(getNumbers(pipe, 'Vertices'), pdfVertices), 'pt');
  await record(testInfo, 'sheet 01 saved rectangle /Rect', [307, 214, 379, 250], getNumbers(square, 'Rect'), 'pt');

  await expect(page.getByTestId('piping-3d-viewer')).toHaveCount(0);
  await expect(page.getByTestId('cad-3d-viewport-dock')).toHaveCount(0);

  await viewSheet(page, takeoff, 2);
  const scroller = page.getByRole('region', { name: 'PDF viewport' });
  const scrollTop = () => scroller.evaluate((element) => element.scrollTop);
  await expect.poll(scrollTop).toBeGreaterThan(0);
  const scrollBefore3d = await scrollTop();
  const started = performance.now();
  await engineeringTools(page);
  await canvasButton(page).click();
  await page.getByRole('button', { name: 'Show all geometry' }).click();
  await page.getByRole('button', { name: 'Piping · All Pages' }).click();
  const scene = page.getByTestId('piping-3d-viewer');
  await expect(scene.getByText('(3 nodes)', { exact: true })).toBeVisible();
  await expect.poll(() => cadModule.requests.length).toBe(1);
  const activate3dMs = performance.now() - started;
  await scene.getByTestId('piping-mode-wireframe').click();
  const toggle = scene.getByRole('button', { name: 'Pipe labels' });
  const wireframe = scene.getByTestId('piping-wireframe');
  const labels = wireframe.locator('[data-pipe-label]');
  await expect(wireframe.locator('[data-pipe-label="node"]')).toHaveCount(3);
  const geometry = wireframe.locator('line, circle, polygon, rect');
  const geometryCount = await geometry.count();
  expect(geometryCount).toBeGreaterThan(3);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.press('Space');
  await expect(labels).toHaveCount(0);
  await expect(geometry).toHaveCount(geometryCount);
  await scene.getByRole('button', { name: 'Solid 3D' }).click();
  await expect.poll(async () => (await contexts()).software).toBeGreaterThan(0);
  await expect(scene.getByTestId('piping-volumetric-canvas')).toBeVisible();
  await scene.getByTestId('piping-mode-wireframe').click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(labels).toHaveCount(0);
  await toggle.click();
  await expect(wireframe.locator('[data-pipe-label="node"]')).toHaveCount(3);
  await page.getByRole('button', { name: 'Back to PDF' }).click();
  await expect(canvasButton(page)).toBeFocused();
  await expect(page.getByRole('region',{name:'Normal PDF'})).toBeVisible();
  await expect(page.getByTestId('workspace-3d-canvas-container')).toHaveCount(0);
  // Give any frame callbacks queued during teardown a chance to run.
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await record(testInfo, 'PDF scroll offset after returning to 2D', scrollBefore3d, await scrollTop(), 'px');
  await record(testInfo, '3D context calls outside the open workspace', 0, (await contexts()).outsideWorkspace, 'contexts');
  await testInfo.attach('cad-canvas-timing', {
    contentType: 'application/json',
    body: JSON.stringify({
      fixture: 'R01',
      fixtureSha256,
      browserVersion: browser.version(),
      platform: process.platform,
      viewBackend: 'forced-software',
      pdfOpenMs,
      regionPortMs,
      activate3dMs,
    }),
  });
});

test('R01 takeoff combines millimetres and inches with current page calibration', async ({ page }, testInfo) => {
  await openFixture(page, await fixtureBytes());
  for (const sheet of [2, 3]) {
    const input = page.locator('input[inputmode="numeric"][aria-label^="Page "]');
    await input.first().fill(String(sheet));
    await input.first().press('Enter');
    const port = await openPdfPort(page);
    await port.getByTestId('port-page-vectors-btn').click();
    await expect(port.getByTestId('vector-port-status')).toHaveText(/^Ported 0 polylines, 1 lines/);
    await expect(page.getByTestId('piping-3d-viewer').getByText('(2 nodes)', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back to PDF' }).click();
  }
  const takeoff = (await openMtoTakeoff(page)).getByTestId('takeoff-inspector-tab');
  await takeoff.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByLabel('Display Unit').selectOption('in');
  await page.getByRole('button', { name: 'Apply Calibration', exact: true }).click();
  await expect(takeoff.getByText('100 in', { exact: true }).first()).toBeVisible();
  await takeoff.getByRole('button', { name: 'All Pages', exact: true }).click();
  await expect(takeoff.getByText('5,080 mm', { exact: true })).toBeVisible();
  const rows = (await takeoffCsv(page, takeoff)).trimEnd().split(/\r?\n/);
  await record(testInfo, 'sheet 02 and 03 export rows',
    ['line,"4""-P-201-CS",1,2540.00,-,mm,2', 'line,"4""-P-202-CS",1,100.00,-,in,3'],
    rows.filter((row) => row.startsWith('line,')).sort(), 'sheet display unit');
  await record(testInfo, 'sheet 02 and 03 consolidated total',
    'TOTAL,All Annotations,2,5080.00,-,mm,', rows.at(-1), 'mm');
  await expect(page.getByTestId('workspace-3d-canvas-container')).toHaveCount(0);
});

test('R01 rotated CropBox uses the transformed region and preserves physical length', async ({ page }, testInfo) => {
  const doc = await PDFDocument.load(await fixtureBytes());
  doc.getPage(0).setCropBox(40, 200, 400, 170);
  doc.getPage(0).setRotation(degrees(90));
  await openFixture(page, Buffer.from(await doc.save()), 'cad-canvas-basis-r01-cropped-rotated.pdf');
  await portRegion(page, 'Pipe Runs', [10, 12, 56, 100], /^Ported region: 1 polylines, 0 lines, 0 rects/, [170, 400]);
  await expect(page.locator('[data-annotation-type="perimeter-takeoff"]')).toHaveCount(0);
  const takeoff = (await openMtoTakeoff(page)).getByTestId('takeoff-inspector-tab');
  await takeoff.getByRole('checkbox',{name:/^Select /}).first().check();
  await takeoff.getByRole('button',{name:'Publish checked geometry…'}).click();
  await takeoff.getByRole('button',{name:'Confirm Publish to PDF'}).click();
  await expect(takeoff).toContainText('Selected items published to PDF.');
  const rotatedVertices = [50, 20, 50, 92, 14, 92];
  await record(testInfo, 'rotated and cropped canvas vertices', rotatedVertices,
    orderedVertices(await visiblePipeVertices(page), rotatedVertices), 'pt');
  await record(testInfo, 'rotated and cropped takeoff total',
    'TOTAL,All Annotations,1,3810.00,-,mm,',
    (await takeoffCsv(page, takeoff)).trimEnd().split(/\r?\n/).at(-1), 'mm');
});

test('R01 mobile 3D load can be closed while pending and resets on same-file reopen', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 840 });
  const cadModule = await watch3DModule(page);
  const bytes = await fixtureBytes();
  await openFixture(page, bytes);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(cadModule.matches, async (route) => {
    await pending;
    await route.continue();
  });
  try {
    await engineeringTools(page);
    await canvasButton(page).click();
    await expect(page.getByText('Loading Canvas…', { exact: true })).toBeVisible();
    await expect.poll(() => cadModule.requests.length).toBe(1);
    await page.getByRole('button', { name: 'Back to PDF' }).click();
    await expect(page.getByTestId('workspace-3d-canvas-container')).toHaveCount(0);
    const response = page.waitForResponse((candidate) => cadModule.matches(new URL(candidate.url())));
    release();
    await response;
    await expect(page.getByTestId('piping-3d-viewer')).toHaveCount(0);
  } finally {
    release();
  }
  await engineeringTools(page);
  await canvasButton(page).click();
  await expect(page.getByTestId('piping-3d-viewer')).toBeVisible();
  await page.evaluate((source) => {
    const file = new File([new Uint8Array(source)], 'r01-reopened.pdf', { type: 'application/pdf' });
    window.showOpenFilePicker = async () => [{ kind: 'file', name: file.name, getFile: async () => file } as FileSystemFileHandle];
  }, Array.from(bytes));
  await page.keyboard.press('Control+o');
  await expect(page).toHaveTitle('r01-reopened.pdf - DocPlane');
  await expect(page.locator('[data-page="1"]')).toBeVisible();
  await record(testInfo, 'mobile 3D views after same-file reopen', 0, await page.getByTestId('workspace-3d-canvas-container').count(), 'views');
});

test('Engg opens Canvas, and checked takeoff geometry excludes unchecked rows and copied text', async ({ page }) => {
  await openFixture(page, await fixtureBytes());
  await page.getByRole('tab', { name: 'Draw', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Show 3D Canvas' })).toHaveCount(0);
  await openCanvasWorkspace(page);
  await expect(page.getByTestId('workspace-3d-canvas-container')).toBeVisible();
  await page.getByRole('button', { name: 'Back to PDF', exact: true }).click();
  await expect(page.getByTestId('workspace-3d-canvas-container')).toHaveCount(0);

  const port = await openPdfPort(page);
  await port.getByRole('button', { name: 'CAD Shapes', exact: true }).click();
  await port.getByRole('checkbox', { name: 'Convert to editable Canvas objects' }).check();
  await expect(port.getByRole('checkbox', { name: 'Auto Branch Tags' })).toHaveCount(0);
  const regions=await openPortRegion(page,port);
  await regions.getByRole('button',{name:'Draw new region',exact:true}).click();
  await regions.getByRole('button',{name:'Cancel rectangle',exact:true}).click();
  await expandRegionTools(regions, 'More canvas tools');
  await expect(regions.getByRole('button',{name:'Port selection/region'})).toBeDisabled();
  await openCanvasPdfTools(page);
  await expect(page.getByTestId('piping-3d-viewer')).toHaveCount(0);
  await port.getByRole('checkbox', { name: 'Copy PDF text labels (2D only)' }).check();
  await port.getByTestId('port-page-vectors-btn').click();
  const canvas = page.getByTestId('workspace-3d-canvas-container');
  const shapePreview = canvas.getByRole('img', { name: 'CAD outlines from page 1' });
  await expect(shapePreview.locator('polyline').first()).toBeVisible();
  const initialShapeCount = await shapePreview.locator('polyline').count();
  expect(initialShapeCount).toBeGreaterThan(1);
  await page.getByRole('button', { name: 'Back to PDF', exact: true }).click();

  const takeoff = (await openMtoTakeoff(page)).getByTestId('takeoff-inspector-tab');
  const loadChecked = takeoff.getByRole('button', { name: 'Load checked to 3D Canvas' });
  await expect(loadChecked).toBeDisabled();
  const copiedText = takeoff.getByRole('checkbox', { name: /Select .*textbox/ }).first();
  await copiedText.check();
  await expect(loadChecked).toBeDisabled();
  await copiedText.uncheck();
  await takeoff.getByRole('checkbox', { name: /Select .*shape-rect/ }).first().check();
  await expect(canvas).toHaveCount(0);
  await loadChecked.click();
  await expect(canvas.getByRole('button', { name: 'CAD Shapes' })).toHaveAttribute('aria-pressed', 'true');
  await expect(shapePreview.locator('polyline')).toHaveCount(1);
  await expect(shapePreview.locator('polyline[data-geometry-kind="cad-outline"]')).toHaveCount(1);
  await expect(shapePreview.locator('polyline[data-geometry-kind="pipe-run"]')).toHaveCount(0);
  await expect(canvas.getByText('Page 1 · 1 CAD outline · 0 pipe runs', { exact: true })).toBeVisible();
});

test('text-only Port Page does not switch to Canvas or create a takeoff item', async ({ page }) => {
  const input = await PDFDocument.create();
  input.addPage([500, 400]).drawText('MTO description with no geometry', { x: 60, y: 200 });
  await openFixture(page, Buffer.from(await input.save()), 'text-only-mto.pdf');
  const port = await openPdfPort(page);
  await port.getByRole('button', { name: 'CAD Shapes', exact: true }).click();
  await port.getByRole('checkbox', { name: 'Convert to editable Canvas objects' }).check();
  await port.getByRole('checkbox', { name: 'Copy PDF text labels (2D only)' }).check();
  await port.getByTestId('port-page-vectors-btn').click();
  await expect(port.getByTestId('vector-port-status')).toHaveText('No geometry for the selected Canvas mode was found.');
  await expect(page.getByTestId('piping-3d-viewer')).toHaveCount(0);
  await expect((await openMtoTakeoff(page)).getByText('Aggregated Takeoff Items (0)')).toBeVisible();
});
