import { engineeringTools, openCanvasPdfTools } from './fixtures/enggTools';
import { expandRegionTools, drawSourceRectangle, openPortRegion } from './fixtures/sourceRegionSelection';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { degrees, PDFDocument, rgb } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function open(page: Page, onSource?: (bytes:Buffer)=>void, croppedAndRotated = false, onPdf?: (page:Page)=>Promise<void>) {
  await stubNativeFilePickers(page);
  const pdf = await PDFDocument.create();
  const p = pdf.addPage([500, 400]);
  p.drawLine({ start: { x: 40, y: 300 }, end: { x: 250, y: 300 }, thickness: 5, color: rgb(0, 0, 0) });
  p.drawLine({ start: { x: 350, y: 90 }, end: { x: 450, y: 90 }, thickness: 5, color: rgb(0, 0, 0) });
  p.drawText('REFERENCE LABEL ONLY', { x: 40, y: 220, size: 13 });
  if (croppedAndRotated) { p.setCropBox(20, 30, 450, 340); p.setRotation(degrees(90)); }
  await page.goto('/');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click()]);
  const source=Buffer.from(await pdf.save());
  onSource?.(source);
  await chooser.setFiles({ name: 'source-scene.pdf', mimeType: 'application/pdf', buffer: source });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  if(onPdf) await onPdf(page);
  await openCanvasPdfTools(page);
  const port = page.getByTestId('pdf-vector-port-panel');
  await port.getByRole('button', { name: 'CAD Shapes', exact: true }).click();
  return port;
}

test('reference and editable paths are separate and preview edits can be undone', async ({ page }) => {
  const pdfCanvas = page.locator('[data-page="1"] canvas').first();
  const pdfPixels = () => pdfCanvas.evaluate((node: HTMLCanvasElement) => node.toDataURL());
  let originalPdfPixels = '';
  const port = await open(page, undefined, false, async () => {
    await expect.poll(() => pdfCanvas.evaluate((node: HTMLCanvasElement) => {
      const image = node.getContext('2d')!.getImageData(0, 0, node.width, node.height).data;
      return image.some((v,i) => i%4===0 && v<128 && image[i+3]>128);
    })).toBe(true);
    originalPdfPixels = await pdfPixels();
  });
  // Pixel equality requires a single render basis. The live engineering pane
  // otherwise refits when edit/recovery status adds or removes a wrapped row.
  await page.addStyleTag({ content: '[data-testid="source-cad-viewport"] { flex: 0 0 400px !important; height: 400px !important; }' });
  await port.getByTestId('port-page-vectors-btn').click();
  const preview = page.getByTestId('source-cad-preview');
  await expect(preview.getByTestId('source-cad-count')).toHaveText('Page 1: 2 source paths');
  await expect(preview.getByRole('button', { name: 'PDF reference' })).toHaveAttribute('aria-pressed', 'true');
  const canvas = preview.getByTestId('source-cad-canvas');
  const pixels = () => canvas.evaluate((n: HTMLCanvasElement) => n.toDataURL());
  const settled = () => canvas.evaluate(() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await settled();
  const source = await pixels();
  await preview.getByRole('button', { name: 'Paths only' }).click();
  await canvas.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const dims = await canvas.evaluate((n: HTMLCanvasElement) => ({ w: n.clientWidth, h: n.clientHeight }));
  const scale = Math.min(dims.w/500, dims.h/400);
  const before = await pixels();
  expect(before).not.toBe(source);
  await canvas.click({ position: { x: 100*scale, y: 100*scale } });
  await expect(preview.getByTestId('source-cad-selected')).toBeVisible();
  await preview.getByRole('button', { name: 'Hide path' }).click();
  expect(await pixels()).not.toBe(before);
  await preview.getByRole('button', { name: 'Undo preview edit' }).click();
  await canvas.click({position:{x:20*scale,y:20*scale}});
  await expect(preview.getByTestId('source-cad-selected')).toHaveCount(0);
  await expect.poll(pixels).toBe(before);
  await preview.getByRole('button', { name: 'PDF reference' }).click();
  await expect.poll(pixels).toBe(source);
  await expect(port.getByTestId('vector-port-status')).toHaveText('CAD preview ready. No annotations were added.');
  await page.getByRole('button', { name: 'Back to PDF' }).click();
  await expect.poll(pdfPixels).toBe(originalPdfPixels);
  await expect(page.locator('[data-annotation-type="line"]')).toHaveCount(0);
});

test('replacing a PDF with unbacked Canvas edits requires an explicit discard', async ({page}) => {
  const port = await open(page);
  await port.getByTestId('port-page-vectors-btn').click();
  const preview = page.getByTestId('source-cad-preview');
  await expect(preview.getByTestId('source-cad-count')).toHaveText('Page 1: 2 source paths');
  await preview.getByRole('button',{name:'Paths only'}).click();
  const canvas = preview.getByTestId('source-cad-canvas');
  const dims = await canvas.evaluate((n: HTMLCanvasElement) => ({w:n.clientWidth,h:n.clientHeight}));
  const scale = Math.min(dims.w/500,dims.h/400);
  await canvas.click({position:{x:100*scale,y:100*scale}});
  await preview.getByRole('button',{name:'Hide path'}).click();
  await expect(preview.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
  await page.getByRole('button',{name:'Back to PDF'}).click();

  await page.getByRole('tab',{name:'File'}).click();
  await page.getByRole('button',{name:'New Blank Document',exact:true}).first().click();
  const dialog = page.getByRole('dialog',{name:'New Blank Document'});
  await dialog.getByLabel('Document name').fill('Replacement');
  await dialog.getByRole('button',{name:'Create PDF'}).click();
  await expect(dialog.getByText(/Save Project to retain/)).toBeVisible();
  await dialog.getByRole('button',{name:'Keep editing'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('source-scene.pdf',{exact:true}).first()).toBeVisible();
  await page.getByRole('button',{name:'New Blank Document',exact:true}).first().click();
  await dialog.getByLabel('Document name').fill('Replacement');
  await dialog.getByRole('button',{name:'Create PDF'}).click();
  await dialog.getByRole('button',{name:'Discard and create'}).click();
  await expect(page.getByText('Replacement.pdf',{exact:true}).first()).toBeVisible();
});

async function selectCadRegion(page:Page,port:ReturnType<Page['getByTestId']>){
  const regions=await openPortRegion(page,port);
  await drawSourceRectangle(page,regions,[20,70,270,135]);
  await expandRegionTools(regions, 'More canvas tools');
  await regions.getByRole('button',{name:'Port selection/region'}).click();
}

test('Port Region reports geometry outside the selection and adds no annotations', async ({ page }) => {
  const port = await open(page);
  await selectCadRegion(page,port);
  const workspace=page.getByRole('region',{name:'Engineering V3 workspace'});
  await expect(workspace.getByTestId('source-cad-count')).toHaveText('Page 1 region: 1 source path');
  await expect(page.getByTestId('source-cad-receipt')).toContainText('1 outside selection');
  await expect(port.getByTestId('vector-port-status')).toContainText('No annotations were added');
});

test('Pipe Runs ports to V3 by default; only explicit conversion places PDF annotations',async({page})=>{
  const port=await open(page);
  await port.getByRole('button',{name:'Pipe Runs',exact:true}).click();
  const regions=await openPortRegion(page,port);
  await drawSourceRectangle(page,regions,[20,70,270,135]);
  await expandRegionTools(regions, 'More canvas tools');
  await expect(regions.getByLabel('Canvas output')).toHaveValue('pipe');
  await expandRegionTools(regions, 'More canvas tools');
  await regions.getByRole('button',{name:'Port selection/region'}).click();
  const workspace=page.getByRole('region',{name:'Engineering V3 workspace'});
  await expect(workspace.getByLabel('Purpose',{exact:true})).toHaveValue('piping');
  await expect(workspace.getByText(/1 routes ·/)).toBeVisible({timeout:15000});
  await expect(port.getByTestId('vector-port-status')).toContainText('No annotations were added');
  await expect(page.getByRole('region',{name:'Normal PDF'}).locator('[data-annotation-type]')).toHaveCount(0);

  await workspace.getByRole('button',{name:'Back to Source Regions'}).click();
  await expandRegionTools(regions, 'More canvas tools');
  await regions.getByLabel('Canvas output').selectOption('pipeAnnotations');
  await expandRegionTools(regions, 'More canvas tools');
  await regions.getByRole('button',{name:'Port selection/region'}).click();
  await expect(port.getByTestId('vector-port-status')).toContainText('Ported region:');
  await expect(page.getByRole('button',{name:'Pipe Runs · Loaded Geometry'})).toBeVisible();
});
test('Canvas V3 restores region display, zoom and pan across tools and Back', async ({page})=>{
  await page.setViewportSize({width:1440,height:1050});
  const pdfViewport=page.getByRole('region',{name:'PDF viewport'});
  const pdfOffsets=()=>pdfViewport.evaluate(el=>[el.scrollLeft,el.scrollTop]);
  let pdfScroll: number[] = [];
  const port=await open(page,undefined,false,async()=>{pdfScroll=await pdfOffsets();});
  await selectCadRegion(page,port);
  const workspace=page.getByRole('region',{name:'Engineering V3 workspace'});
  const preview=workspace.getByTestId('source-cad-preview'),canvas=preview.getByTestId('source-cad-canvas');
  await preview.getByRole('button',{name:'Fit Page',exact:true}).click();
  await expect(preview.getByTestId('source-cad-count')).toHaveText('Page 1 region: 1 source path');
  await preview.getByRole('button',{name:'Fit Region',exact:true}).click();
  await preview.getByRole('button',{name:'Paths only',exact:true}).click();
  const zoom=preview.getByLabel('CAD preview zoom');
  await preview.getByRole('button',{name:'Zoom in',exact:true}).click();
  await expect(zoom).toHaveValue('1.5');
  await preview.getByRole('button',{name:'Zoom out',exact:true}).click();
  await expect(zoom).toHaveValue('1');
  await zoom.selectOption('4');
  const viewport=preview.getByTestId('source-cad-viewport');
  const scroll=()=>viewport.evaluate(el=>[el.scrollLeft,el.scrollTop]);
  await preview.getByRole('button',{name:'Pan',exact:true}).click();
  await canvas.scrollIntoViewIfNeeded();
  const anchor=await canvas.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    const x=Math.min(innerWidth-25,rect.right-25,Math.max(130,rect.left+rect.width*.62));
    const min=Math.max(0,rect.top),max=Math.min(innerHeight,rect.bottom);
    for(let y=min+12;y<max-12;y+=16)if(document.elementFromPoint(x,y)===el)return{x,y};
    throw new Error('No visible CAD pan target');
  });
  const origin=await scroll();
  await page.mouse.move(anchor.x,anchor.y);await page.mouse.down();await page.mouse.move(anchor.x-95,anchor.y,{steps:7});await page.mouse.up();
  await expect.poll(async()=>(await scroll())[0]).toBeGreaterThan(origin[0]);
  await expect(preview.getByTestId('source-cad-selected')).toHaveCount(0);
  await expect(preview.getByTestId('source-cad-project-count')).toContainText('0 CAD edits');
  const panned=await scroll();

  await workspace.getByRole('button',{name:'Engineering routes',exact:true}).click();
  await expect(preview).toHaveCount(0);
  await workspace.getByRole('button',{name:'Native CAD',exact:true}).click();
  await expect(preview.getByRole('button',{name:'Paths only',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(zoom).toHaveValue('4');
  await expect.poll(scroll).toEqual(panned);
  await expect(preview.getByRole('button',{name:'Scaled Plan',exact:true})).toHaveCount(0);

  await workspace.getByRole('button',{name:'Back to Source Regions',exact:true}).click();
  await expect(workspace).toHaveCount(0);
  await expandRegionTools(page.getByRole('region', { name: 'Source Regions', exact: true }), 'More canvas tools');
  await page.getByRole('button',{name:'Port selection/region',exact:true}).click();
  await expect(preview.getByRole('button',{name:'Paths only',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(zoom).toHaveValue('4');
  await expect.poll(scroll).toEqual(panned);
  await page.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await expect.poll(pdfOffsets).toEqual(pdfScroll);
});

test('matching legacy PDF CAD edits migrate and V3 changes survive normal Save Project',async({page,browser})=>{
  const {readFile}=await import('node:fs/promises'),{default:JSZip}=await import('jszip');
  await stubNativeFilePickers(page);
  await page.goto('/');
  await page.getByRole('tab',{name:'Write',exact:true}).click();
  // Captured with the pre-cutover editor: source PDF is the two-line synthetic sheet above.
  const legacyPath=fileURLToPath(new URL('./fixtures/legacy-v2-hidden-source-scene.pdfhub.zip',import.meta.url));
  const legacyZip=await JSZip.loadAsync(await readFile(legacyPath));
  const original=Buffer.from(await legacyZip.file('original.pdf')!.async('uint8array'));
  const {cadProject}=JSON.parse(await legacyZip.file('manifest.json')!.async('text'));
  const [{pathId}]=cadProject.edits;
  await page.getByLabel('Import editable Writer project or PDF').setInputFiles(legacyPath);
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible({timeout:30000});
  const port=page.getByTestId('pdf-vector-port-panel');
  if(!(await port.isVisible()))await openCanvasPdfTools(page);
  await port.getByRole('button',{name:'CAD Shapes',exact:true}).click();

  await selectCadRegion(page,port);
  const workspace=page.getByRole('region',{name:'Engineering V3 workspace'});
  const preview=workspace.getByTestId('source-cad-preview');
  await expect(preview.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
  await expect(port.getByTestId('vector-port-status')).toContainText('Restored 1 matching CAD edits');
  await expect(preview.getByRole('button',{name:'Undo preview edit'})).toHaveCount(0);
  await preview.getByRole('button',{name:'Paths only'}).click();
  await preview.getByRole('button',{name:'Edit paths'}).click();
  await preview.getByLabel('Edited CAD paths').selectOption(pathId);
  await preview.getByRole('button',{name:'Restore visibility',exact:true}).click();
  await expect(preview.getByTestId('source-cad-project-count')).toContainText('0 CAD edits');
  await workspace.getByRole('button',{name:'Undo project edit',exact:true}).click();
  await expect(preview.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
  await workspace.getByRole('button',{name:'Redo project edit',exact:true}).click();
  await expect(preview.getByTestId('source-cad-project-count')).toContainText('0 CAD edits');
  await workspace.getByRole('button',{name:'Back to Source Regions',exact:true}).click();
  await expandRegionTools(page.getByRole('region', { name: 'Source Regions', exact: true }), 'More canvas tools');
  await page.getByRole('button',{name:'Port selection/region',exact:true}).click();
  await expect(preview.getByTestId('source-cad-project-count')).toContainText('0 CAD edits');
  await workspace.getByRole('button',{name:'Back to Source Regions',exact:true}).click();

  await page.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await page.getByRole('tab',{name:'Write',exact:true}).click();
  const [download]=await Promise.all([page.waitForEvent('download',d=>d.suggestedFilename().endsWith('.pdfhub.zip')),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const archive=await readFile(await download.path()),zip=await JSZip.loadAsync(archive);
  expect(Buffer.from(await zip.file('original.pdf')!.async('uint8array')).equals(original!)).toBe(true);
  const fresh=await browser.newContext({viewport:page.viewportSize()??undefined});
  try{
    const restored=await fresh.newPage();await stubNativeFilePickers(restored);
    await restored.goto(new URL('/Pdf-Hub/',page.url()).href);
    await restored.getByRole('tab',{name:'Write',exact:true}).click();
    await restored.getByLabel('Import editable Writer project or PDF').setInputFiles({name:'cad-v3-region.pdfhub.zip',mimeType:'application/zip',buffer:archive});
    await expect(restored.locator('[data-page="1"] canvas').first()).toBeVisible({timeout:30000});
    const inspector=restored.getByTestId('pdf-vector-port-panel');
    if(!(await inspector.isVisible()))await openCanvasPdfTools(restored);
    await inspector.getByRole('button',{name:'CAD Shapes',exact:true}).click();
    const regions=await openPortRegion(restored,inspector);
    await regions.getByRole('list',{name:'Saved source regions'}).getByRole('button',{name:'Page 1 selection',exact:true}).click();
    await expandRegionTools(regions, 'More canvas tools');
    await regions.getByRole('button',{name:'Port selection/region',exact:true}).click();
    const reopened=restored.getByRole('region',{name:'Engineering V3 workspace'}).getByTestId('source-cad-preview');
    await expect(reopened.getByTestId('source-cad-project-count')).toContainText('0 CAD edits');
    await expect(reopened.getByTestId('source-cad-count')).toHaveText('Page 1 region: 1 source path');
  }finally{await fresh.close();}
});

test('Escape cancels a pending whole-page plan-area capture without leaving Canvas', async ({page}) => {
  const port=await open(page);
  await port.getByTestId('port-page-vectors-btn').click();
  const preview=page.getByTestId('source-cad-preview'),canvas=preview.getByTestId('source-cad-canvas');
  await preview.getByRole('button',{name:'Scaled Plan',exact:true}).click();
  const cal=preview.getByTestId('scaled-plan-calibration');
  await cal.getByRole('checkbox').check();
  const capture=cal.getByRole('button',{name:'Select plan area',exact:true});
  await capture.click();
  await canvas.click({position:{x:18,y:18}});
  await expect(canvas).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(cal.getByRole('button',{name:'Cancel capture',exact:true})).toBeDisabled();
  await expect(preview).toBeVisible();
  await preview.getByRole('button',{name:'Paths only',exact:true}).click();
});

test.describe('touch navigation',()=>{
  test.use({hasTouch:true});
  test('pinch zooms the CAD viewport at mobile width without selecting a path',async({page,context})=>{
    await page.setViewportSize({width:430,height:900});
    const port=await open(page);
    await port.getByTestId('port-page-vectors-btn').click();
    const preview=page.getByTestId('source-cad-preview');
    await expect(preview).toBeAttached();
    await expect(preview).toBeVisible();
    await preview.getByRole('button',{name:'Paths only',exact:true}).click();
    const nav=preview.getByRole('toolbar',{name:'2D Canvas navigation'});
    await expect(nav.getByRole('button',{name:'Fit Page',exact:true})).toBeVisible();
    const canvas=preview.getByTestId('source-cad-canvas');
    await canvas.scrollIntoViewIfNeeded();
    // The scene can extend below its scroll viewport once the region toolbar is visible.
    // Use two touch points inside the visible drawing, not the center of the unclipped scene.
    const {x,y,width,height}=await canvas.evaluate(element=>{
      const box=element.getBoundingClientRect();
      const clip=element.closest('[data-testid="source-cad-viewport"]')?.getBoundingClientRect()??box;
      const left=Math.max(box.left,clip.left,0),right=Math.min(box.right,clip.right,innerWidth);
      const top=Math.max(box.top,clip.top,0),bottom=Math.min(box.bottom,clip.bottom,innerHeight);
      return {x:Math.round((left+right)/2),y:Math.round((top+bottom)/2),width:right-left,height:bottom-top};
    });
    expect(width).toBeGreaterThan(120);
    expect(height).toBeGreaterThan(20);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(430);
    expect(await canvas.evaluate((element,p)=>[p.x-55,p.x+55].every(x=>document.elementFromPoint(x,p.y)===element),{x,y})).toBe(true);
    const cdp=await context.newCDPSession(page);
    const points=(d:number)=>[{x:x-d,y,id:1},{x:x+d,y,id:2}];
    try {
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(22)});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points(55)});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await expect.poll(async()=>Number(await preview.getByLabel('CAD preview zoom').inputValue())).toBeGreaterThan(1);
      await expect(preview.getByTestId('source-cad-selected')).toHaveCount(0);
      await expect(preview.getByTestId('source-cad-project-count')).toContainText('0 CAD edits');
    } finally {await cdp.detach();}
  });
});

// The canvas sits inside a scrollable engineering pane; when the app layout
// wraps its controls, a client-space point calculated offscreen is not clickable.
async function visibleFixtureCadPoint(preview: Locator, point: { x: number; y: number }) {
  const canvas = preview.getByTestId('source-cad-canvas');
  await canvas.scrollIntoViewIfNeeded();
  await canvas.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Missing source canvas');
  const zoom = Number(await preview.getByLabel('CAD preview zoom').inputValue());
  const scale = Math.min(box.width / 500, box.height / 400) * zoom;
  const [scrollX, scrollY] = await preview.getByTestId('source-cad-viewport').evaluate(el => [el.scrollLeft, el.scrollTop]);
  const target = { x: box.x + point.x * scale - scrollX, y: box.y + point.y * scale - scrollY };
  await expect.poll(() => canvas.evaluate((el, p) => document.elementFromPoint(p.x, p.y) === el, target)).toBe(true);
  return { ...target, canvasTop: box.y, scale };
}

test('Move path previews a single drag, cancels safely and records one undo step',async({page})=>{
  await page.setViewportSize({width:1440,height:1000});
  const port=await open(page);
  await port.getByTestId('port-page-vectors-btn').click();
  const preview=page.getByTestId('source-cad-preview');
  await preview.getByRole('button',{name:'Edit paths',exact:true}).click();
  const editor=preview.getByRole('region',{name:'CAD path editing'});
  const source=await visibleFixtureCadPoint(preview,{x:100,y:100});
  await page.mouse.click(source.x,source.y);
  const path=await editor.getByTestId('source-cad-selected').innerText();
  const move=editor.getByRole('button',{name:'Move path',exact:true});
  const ghost=preview.getByTestId('cad-move-ghost'),count=preview.getByTestId('source-cad-project-count');
  const x=editor.getByLabel('CAD X offset in PDF points'),y=editor.getByLabel('CAD Y offset in PDF points');

  await move.click();await expect(move).toHaveAttribute('aria-pressed','true');
  // Another visible path is not the selected target.
  const neighbor=await visibleFixtureCadPoint(preview,{x:400,y:310});
  await page.mouse.move(neighbor.x,neighbor.y);await page.mouse.down();
  await page.mouse.move(neighbor.x+35,neighbor.y-18,{steps:4});await page.mouse.up();
  await expect(count).toContainText('0 CAD edits');
  await expect(editor.getByTestId('source-cad-selected')).toHaveText(path);

  const begin=async()=>{
    const point=await visibleFixtureCadPoint(preview,{x:100,y:100});
    await page.mouse.move(point.x,point.y);await page.mouse.down();
    await page.mouse.move(point.x+36,point.y-28,{steps:6});
    await expect(ghost).toBeVisible();
    await expect(count).toContainText('0 CAD edits');
    return point;
  };
  await begin();
  await page.keyboard.press('Escape');await page.mouse.up();
  await expect(ghost).toHaveCount(0);
  await expect(count).toContainText('0 CAD edits');
  await expect(move).toHaveAttribute('aria-pressed','false');
  await expect(editor.getByTestId('source-cad-selected')).toHaveText(path);

  await move.click();
  const cancelled=await begin();
  await page.mouse.move(cancelled.x,cancelled.canvasTop-8,{steps:4});await page.mouse.up();
  await expect(count).toContainText('0 CAD edits');
  await expect(ghost).toHaveCount(0);

  const committed=await begin();await page.mouse.up();
  await expect(count).toContainText('1 CAD edit');
  await expect(ghost).toHaveCount(0);
  const dx=Number(await x.inputValue()),dy=Number(await y.inputValue());
  expect(dx).toBeCloseTo(36/committed.scale,1);expect(dy).toBeCloseTo(-28/committed.scale,1);
  await editor.getByRole('button',{name:'Undo preview edit',exact:true}).click();
  await expect(count).toContainText('0 CAD edits');
  await expect(editor.getByRole('button',{name:'Undo preview edit',exact:true})).toBeDisabled();
  await editor.getByRole('button',{name:'Redo preview edit',exact:true}).click();
  await expect(x).toHaveValue(String(dx));await expect(y).toHaveValue(String(dy));
  await expect(count).toContainText('1 CAD edit');
});

test('explicit path edits undo, redo and reopen through the existing Save Project route', async({page,browser})=>{
  const {readFile}=await import('node:fs/promises');
  const {default:JSZip}=await import('jszip');
  let original:Buffer|undefined;
  const port=await open(page,bytes=>{original=bytes;});
  await port.getByTestId('port-page-vectors-btn').click();
  const preview=page.getByTestId('source-cad-preview');
  await preview.getByRole('button',{name:'Edit paths',exact:true}).click();
  const editor=preview.getByRole('region',{name:'CAD path editing'});
  const canvas=preview.getByTestId('source-cad-canvas');
  await canvas.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const box=await canvas.boundingBox();if(!box)throw new Error('No edit viewport');
  const scale=Math.min(box.width/500,box.height/400);
  await canvas.click({position:{x:110*scale,y:100*scale}});
  const selected=editor.getByTestId('source-cad-selected');
  await expect(selected).toHaveText(/Selected: cad-op-path-1-/);
  const ink=()=>canvas.evaluate((node:HTMLCanvasElement)=>{
    const s=Math.min(node.width/500,node.height/400),ctx=node.getContext('2d')!;
    return [[110,100],[122.5,91.75],[400,310]].map(([px,py])=>{
      const data=ctx.getImageData(Math.round(px*s),Math.floor(py*s)-1,1,3).data;
      return data.some((v,i)=>i%4===1&&v<150);
    });
  });
  await expect.poll(ink).toEqual([true,false,true]);
  const pathId=(await selected.innerText()).replace('Selected: ','');
  const x=editor.getByLabel('CAD X offset in PDF points'),y=editor.getByLabel('CAD Y offset in PDF points');
  const btn=(name:string)=>editor.getByRole('button',{name,exact:true});
  await x.fill('15000');await btn('Apply offsets').click();
  await expect(preview.getByRole('alert')).toContainText('PDF points');
  await expect(preview.getByTestId('source-cad-project-count')).toContainText('0 CAD edits');
  await x.fill('12.5');await y.fill('-8.25');await btn('Apply offsets').click();
  await expect(preview.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
  await expect.poll(ink).toEqual([false,true,true]);
  await btn('Hide path').click();
  await expect.poll(ink).toEqual([false,false,true]);
  await expect(btn('Restore visibility')).toBeVisible();
  await btn('Restore visibility').click();
  await btn('Undo preview edit').click();
  await expect(btn('Restore visibility')).toBeVisible();
  await btn('Redo preview edit').click();
  await expect(btn('Hide path')).toBeVisible();
  await expect(x).toHaveValue('12.5');await expect(y).toHaveValue('-8.25');

  await btn('Reset to source').click();
  await expect(preview.getByTestId('source-cad-project-count')).toContainText('0 CAD edits');
  await btn('Undo preview edit').click();
  await expect(x).toHaveValue('12.5');await expect(y).toHaveValue('-8.25');
  await btn('Hide path').click();
  await expect(btn('Redo preview edit')).toBeDisabled();

  const backup = page.getByRole('region', { name: 'Canvas project backup' });
  await expect(backup).toContainText('Canvas V3 edits: 1 scope to back up');
  await backup.getByRole('button', { name: 'Go to Save Project', exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(page.getByRole('tab',{name:'Write',exact:true})).toHaveAttribute('aria-selected','true');

  // A failed browser handoff must not advance the snapshot even if the ZIP bytes were built.
  await page.evaluate(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download.endsWith('.pdfhub.zip')) return click.call(this);
      HTMLAnchorElement.prototype.click = click;
      document.documentElement.dataset.zipHandoffFailed = 'true';
      throw new Error('Simulated ZIP handoff failure');
    };
  });
  await page.getByRole('button', { name: 'Save Project', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-zip-handoff-failed', 'true');
  await (await engineeringTools(page)).getByRole('button', { name: 'Canvas', exact: true }).click();
  await expect(backup).toContainText('Canvas V3 edits: 1 scope to back up');
  await backup.getByRole('button', { name: 'Go to Save Project', exact: true }).click();

  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const archive=await readFile(await download.path()),zip=await JSZip.loadAsync(archive);
  expect(Buffer.from(await zip.file('original.pdf')!.async('uint8array')).equals(original!)).toBe(true);
  const {canvasV3}=JSON.parse(await zip.file('engineering.json')!.async('text'));
  expect(canvasV3.regions).toHaveLength(1);
  const edits=Object.values(canvasV3.regions[0].document.cadEdits);
  expect(edits).toMatchObject([{pageNumber:1,pathId,x:12.5,y:-8.25,hidden:true}]);
  expect(edits).toHaveLength(1);
  await (await engineeringTools(page)).getByRole('button', { name: 'Canvas', exact: true }).click();
  await expect(backup).toContainText('match the ZIP last sent to your browser');
  await preview.getByLabel('Edited CAD paths').selectOption(pathId);
  await btn('Reset to source').click();
  await expect(backup).toContainText('Canvas V3 edits: 1 scope to back up');
  await btn('Undo preview edit').click();
  await expect(backup).toContainText('match the ZIP last sent to your browser');

  const fresh=await browser.newContext({viewport:page.viewportSize()??undefined});
  try{
    const restored=await fresh.newPage();await stubNativeFilePickers(restored);
    await restored.goto(new URL('/Pdf-Hub/',page.url()).href);
    await restored.getByRole('tab',{name:'Write',exact:true}).click();
    await restored.getByLabel('Import editable Writer project or PDF').setInputFiles({name:'cad-edits.pdfhub.zip',mimeType:'application/zip',buffer:archive});
    await expect(restored.locator('[data-page="1"] canvas').first()).toBeVisible({timeout:30000});
    await openCanvasPdfTools(restored);
    const panel=restored.getByTestId('pdf-vector-port-panel');
    await panel.getByRole('button',{name:'CAD Shapes',exact:true}).click();
    await panel.getByTestId('port-page-vectors-btn').click();
    const restoredPreview=restored.getByTestId('source-cad-preview');
    await expect(restored.getByRole('region', { name: 'Canvas project backup' })).toContainText('Canvas V3 edits match the opened project ZIP');
    await restoredPreview.getByRole('button',{name:'Edit paths',exact:true}).click();
    await restoredPreview.getByLabel('Edited CAD paths').selectOption(pathId);
    await expect(restoredPreview.getByLabel('CAD X offset in PDF points')).toHaveValue('12.5');
    await expect(restoredPreview.getByLabel('CAD Y offset in PDF points')).toHaveValue('-8.25');
    await restoredPreview.getByRole('button',{name:'Restore visibility',exact:true}).click();
    await expect(restoredPreview.getByRole('button',{name:'Hide path',exact:true})).toBeVisible();
    await expect(restoredPreview.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
  }finally{await fresh.close();}
});

test('CAD path edits survive Save Project and reopen in an independent browser context', async ({ page, browser }) => {
  const { readFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const { default: JSZip } = await import('jszip');
  const port = await open(page);
  await port.getByTestId('port-page-vectors-btn').click();
  const preview = page.getByTestId('source-cad-preview');
  await preview.getByRole('button', { name: 'Paths only' }).click();
  const canvas = preview.getByTestId('source-cad-canvas');
  await canvas.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const dims = await canvas.evaluate((n: HTMLCanvasElement) => ({ w: n.clientWidth, h: n.clientHeight }));
  const scale = Math.min(dims.w/500, dims.h/400);
  const reference = await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL());
  await canvas.click({ position: { x: 100*scale, y: 100*scale } });
  const selected = await preview.getByTestId('source-cad-selected').textContent();
  expect(selected).toMatch(/Selected: cad-op-path-1-/);
  await preview.getByRole('button', { name: 'Nudge right' }).click();
  await preview.getByRole('button', { name: 'Hide path' }).click();
  const edited = await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL());
  expect(edited).not.toBe(reference);
  const drawingSamples = (target: typeof canvas) => target.evaluate((node: HTMLCanvasElement) => {
    const s = Math.min(node.width / 500, node.height / 400);
    const ctx = node.getContext('2d')!;
    // Pixel centers shift with the editor panel height. Score the local
    // ink, not one antialiased edge sample.
    return [[100,100],[400,310]].map(([x,y]) => {
      const data=ctx.getImageData(Math.round(x*s)-1,Math.round(y*s)-1,3,3).data;
      return data.some((v,i)=>i%4===0&&v<128)?0:255;
    });
  });
  const samples = await drawingSamples(canvas);
  expect(samples).toEqual([255, 0]); // hidden path is white; untouched line is still black.

  await page.getByRole('button', { name: 'Back to PDF' }).click();
  await page.getByRole('tab', { name: 'Write' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Save Project',exact:true }).click(),
  ]);
  const archive = await readFile(await download.path());
  const zip = await JSZip.loadAsync(archive);
  const pdfBytes = await zip.file('original.pdf')!.async('uint8array');
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('text'));
  expect(manifest.source.originalPdfSha256).toBe('sha256:' + createHash('sha256').update(pdfBytes).digest('hex'));
  const engineering=JSON.parse(await zip.file('engineering.json')!.async('text'));
  const cadEdits=engineering.canvasV3.regions[0].document.cadEdits;
  const pathId=selected!.replace('Selected: ', '');
  expect(Object.values(cadEdits)).toMatchObject([{pageNumber:1,pathId,x:4,y:0,hidden:true}]);
  const pdf = await PDFDocument.load(pdfBytes);
  expect(pdf.getPages()[0].node.Annots()?.size() ?? 0).toBe(0);

  const fresh = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
  try {
    const restored = await fresh.newPage();
    await stubNativeFilePickers(restored);
    await restored.goto(new URL('/Pdf-Hub/', page.url()).href);
    await restored.getByRole('tab', { name: 'Write' }).click();
    await restored.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name: 'cad-restored.pdfhub.zip', mimeType: 'application/zip', buffer: archive,
    });
    await expect(restored.locator('[data-page="1"] canvas').first()).toBeVisible({ timeout: 30000 });
    const inspector = restored.getByTestId('pdf-vector-port-panel');
    if (!(await inspector.isVisible())) await openCanvasPdfTools(restored);
    await inspector.getByRole('button', { name: 'CAD Shapes', exact: true }).click();
    await inspector.getByTestId('port-page-vectors-btn').click();
    const reopened = restored.getByTestId('source-cad-preview');
    await expect(reopened.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
    await reopened.getByRole('button', { name:'Paths only' }).click();
    const reopenedCanvas = reopened.getByTestId('source-cad-canvas');
    await expect.poll(()=>drawingSamples(reopenedCanvas)).toEqual(samples);

    // Ordinals alone aren't authority. A validly shaped edit with the wrong geometry hash stays unapplied.
    cadEdits[pathId].pathSha256 = 'sha256:' + 'e'.repeat(64);
    zip.file('engineering.json', JSON.stringify(engineering));
    const negativeContext = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
    try {
      const mismatch = await negativeContext.newPage();
      await stubNativeFilePickers(mismatch);
      await mismatch.goto(new URL('/Pdf-Hub/', page.url()).href);
      await mismatch.getByRole('tab', { name: 'Write' }).click();
      await mismatch.getByLabel('Import editable Writer project or PDF').setInputFiles({
        name: 'cad-mismatched-path.pdfhub.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }),
      });
      await expect(mismatch.locator('[data-page="1"] canvas').first()).toBeVisible({ timeout: 30000 });
      const inspector = mismatch.getByTestId('pdf-vector-port-panel');
      if (!(await inspector.isVisible())) await openCanvasPdfTools(mismatch);
      await inspector.getByRole('button', { name: 'CAD Shapes', exact:true }).click();
      await inspector.getByTestId('port-page-vectors-btn').click();
      const unchanged = mismatch.getByTestId('source-cad-preview');
      await expect(unchanged.getByText('1 saved CAD edits did not match a source path and were not applied.')).toBeVisible();
      await unchanged.getByRole('button', { name:'Paths only' }).click();
      await expect.poll(()=>drawingSamples(unchanged.getByTestId('source-cad-canvas'))).toEqual([0,0]);
    } finally { await negativeContext.close(); }
  } finally { await fresh.close(); }
});

test('Fit Selection frames moved ink; Locate on PDF marks only its original position', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const port = await open(page);
  await port.getByTestId('port-page-vectors-btn').click();
  const preview = page.getByTestId('source-cad-preview'), canvas = preview.getByTestId('source-cad-canvas');
  await preview.getByRole('button', { name: 'Edit paths', exact: true }).click();
  const fit = preview.getByRole('button', { name: 'Fit Selection', exact: true });
  const locate = preview.getByRole('button', { name: 'Locate on PDF', exact: true });
  await expect(fit).toBeDisabled();
  await expect(locate).toBeDisabled();
  await canvas.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const box = await canvas.boundingBox();
  if (!box) throw new Error('No source canvas');
  const scale = Math.min(box.width / 500, box.height / 400);
  await canvas.click({ position: { x: 400 * scale, y: 310 * scale } });
  const editor = preview.getByRole('region', { name: 'CAD path editing' });
  await expect(fit).toBeEnabled();
  await editor.getByLabel('CAD X offset in PDF points').fill('-170');
  await editor.getByLabel('CAD Y offset in PDF points').fill('-110');
  await editor.getByRole('button', { name: 'Apply offsets' }).click();
  await fit.click();
  await expect.poll(async () => Number(await preview.getByLabel('CAD preview zoom').inputValue())).toBeGreaterThan(2);
  // The selected (rose) pixels should be centered, not merely enlarged near the pre-edit source.
  await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => {
    const ctx = node.getContext('2d')!;
    const center = ctx.getImageData(Math.floor(node.width / 2) - 4, Math.floor(node.height / 2) - 4, 9, 9).data;
    for (let i = 0; i < center.length; i += 4) if (center[i] === 190 && center[i+1] === 18 && center[i+2] === 60) return true;
    return false;
  })).toBe(true);
  await editor.getByRole('button', { name: 'Undo preview edit' }).click();
  await expect(preview.getByTestId('source-cad-project-count')).toContainText('0 CAD edits');
  await editor.getByRole('button', { name: 'Redo preview edit' }).click();
  await editor.getByRole('button', { name: 'Hide path' }).click();
  await expect(fit).toBeDisabled();
  await expect(locate).toBeEnabled();
  await locate.click();
  const sourcePage = page.locator('[data-page="1"]');
  const marker = sourcePage.getByTestId('cad-source-location');
  await expect(preview).toHaveCount(0);
  await expect(marker).toHaveText('Original CAD path');
  await expect(marker).toBeInViewport();
  const bounds = await sourcePage.boundingBox(), marked = await marker.boundingBox();
  if (!bounds || !marked) throw new Error('Source page or marker missing');
  expect((marked.x + marked.width/2 - bounds.x) / bounds.width).toBeCloseTo(400/500, 2);
  expect((marked.y + marked.height/2 - bounds.y) / bounds.height).toBeCloseTo(310/400, 2);
  await expect(sourcePage.locator('[data-annotation-type]')).toHaveCount(0);
});

test('Locate on PDF uses the crop and rotation basis and reveals the area inside the PDF viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  const pdfViewport = page.getByRole('region', { name: 'PDF viewport' });
  const port = await open(page, undefined, true, async () => {
    const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true });
    for (let i=0; i<10 && await zoomIn.isEnabled(); i++) await zoomIn.click();
    await expect.poll(() => pdfViewport.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await pdfViewport.evaluate(el => el.scrollTo(0, 0));
  });
  await port.getByTestId('port-page-vectors-btn').click();
  const preview = page.getByTestId('source-cad-preview'), canvas = preview.getByTestId('source-cad-canvas');
  await preview.getByRole('button', { name: 'Edit paths', exact: true }).click();
  await canvas.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const box = await canvas.boundingBox();
  if (!box) throw new Error('No source canvas');
  // In a +90-degree view the cropped (400,90) midpoint maps to (60,380).
  const scale = Math.min(box.width / 340, box.height / 450);
  await canvas.click({ position: { x: 60 * scale, y: 380 * scale } });
  await preview.getByRole('button', { name: 'Locate on PDF', exact: true }).click();
  const source = page.locator('[data-page="1"]');
  const marker = source.getByTestId('cad-source-location');
  await expect(marker).toBeInViewport();
  await expect.poll(() => pdfViewport.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const bounds = await source.boundingBox(), marked = await marker.boundingBox();
  if (!bounds || !marked) throw new Error('Source page or marker missing');
  expect((marked.x + marked.width/2 - bounds.x) / bounds.width).toBeCloseTo(60/340, 2);
  expect((marked.y + marked.height/2 - bounds.y) / bounds.height).toBeCloseTo(380/450, 2);
});

test('precision moves lock an axis, snap relative to the drag start and keep exact offsets', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const port = await open(page);
  await port.getByTestId('port-page-vectors-btn').click();
  const preview = page.getByTestId('source-cad-preview');
  await preview.getByRole('button', { name: 'Edit paths', exact: true }).click();
  const editor = preview.getByRole('region', { name: 'CAD path editing' });
  const x = editor.getByLabel('CAD X offset in PDF points'), y = editor.getByLabel('CAD Y offset in PDF points');
  const source = await visibleFixtureCadPoint(preview, { x: 190, y: 100 });
  await page.mouse.click(source.x, source.y);
  const axis = editor.getByLabel('CAD move axis'), step = editor.getByLabel('CAD nudge step in PDF points');
  await axis.selectOption('x');
  // Axis lock applies to interactive move/nudge, not explicit numeric entry.
  await x.fill('12.25'); await y.fill('6.5');
  await editor.getByRole('button', { name: 'Apply offsets', exact: true }).click();
  await step.selectOption('10');
  await editor.getByRole('checkbox', { name: 'Snap drag' }).check();
  await expect(editor.getByRole('button', { name: 'Nudge down', exact: true })).toBeDisabled();
  await preview.getByLabel('CAD preview zoom').selectOption('2');
  await editor.getByRole('button', { name: 'Move path', exact: true }).click();
  const start = await visibleFixtureCadPoint(preview, { x: 202.25, y: 106.5 });
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(start.x, start.y + 17 * start.scale, { steps: 3 });
  await expect(preview.getByTestId('cad-move-ghost')).toHaveCount(0);
  await page.mouse.move(start.x + 27 * start.scale, start.y + 17 * start.scale, { steps: 4 });
  await expect(preview.getByTestId('cad-move-ghost')).toBeVisible();
  await expect(x).toHaveValue('12.25');
  await page.mouse.up();
  await expect(x).toHaveValue('42.25');
  await expect(y).toHaveValue('6.5');
  await editor.getByRole('button', { name: 'Undo preview edit', exact: true }).click();
  await expect(x).toHaveValue('12.25');
  await expect(y).toHaveValue('6.5');
  await axis.selectOption('y');
  await expect(editor.getByRole('button', { name: 'Nudge right', exact: true })).toBeDisabled();
  await step.selectOption('0.25');
  await editor.getByRole('button', { name: 'Nudge up', exact: true }).click();
  await expect(x).toHaveValue('12.25');
  await expect(y).toHaveValue('6.25');
});
