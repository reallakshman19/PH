import { drawSourceRectangle } from './fixtures/sourceRegionSelection';
import { openCanvasPdfTools, openCanvasWorkspace, openMtoTakeoff } from './fixtures/enggTools';
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber, rgb } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('isolated Pipe Runs, table undo, project reopen and explicit publish', async ({page,browser}) => {
  await page.setViewportSize({width:1600,height:1050});
  await stubNativeFilePickers(page);
  const drawing=await PDFDocument.create();
  const sheet=drawing.addPage([500,400]);
  sheet.drawLine({ start:{x:40,y:260},end:{x:160,y:260},thickness:2,color:rgb(0,0,0) });
  sheet.drawText('ORIGINAL DRAWING',{x:35,y:350});
  const source=Buffer.from(await drawing.save());
  await page.goto('./');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'isolated.pdf',mimeType:'application/pdf',buffer:source});
  const pdf=page.getByRole('region',{name:'Normal PDF'});
  await expect(pdf.locator('[data-page="1"] canvas').first()).toBeVisible();
  await openCanvasPdfTools(page);
  const port=page.getByTestId('pdf-vector-port-panel');
  await port.getByTestId('port-page-vectors-btn').click();
  const canvas=page.getByTestId('workspace-3d-canvas-container');
  await expect(canvas.getByTestId('piping-3d-viewer').getByText('(2 nodes)',{exact:true})).toBeVisible();
  const workspace=page.getByRole('region',{name:'Canvas V3 workspace',exact:true});
  await workspace.getByRole('button',{name:'2D',exact:true}).click();
  const plan=workspace.getByRole('img',{name:'2D geometry from page 1'});
  await expect(plan.locator('[data-geometry-kind="pipe-run"]')).toHaveAttribute('points','40,140 160,140');
  await workspace.getByRole('button',{name:'3D',exact:true}).click();
  await expect(canvas.getByTestId('piping-3d-viewer').getByText('(2 nodes)',{exact:true})).toBeVisible();
  await expect(pdf.locator('[data-annotation-type]')).toHaveCount(0);
  await page.getByRole('button',{name:'Back to PDF',exact:true}).click();
  const mto=(await openMtoTakeoff(page)).getByTestId('takeoff-inspector-tab');
  await expect(mto.getByTestId('engineering-object-count')).toHaveText('1 Canvas/MTO objects');

  await page.getByRole('button',{name:'Close MTO Takeoff',exact:true}).click();
  const openCanvas=await openCanvasWorkspace(page);
  await openCanvas.getByText('Branches & exports',{exact:true}).click();
  const branches=openCanvas.getByTestId('takeoff-inspector-tab').filter({has:page.getByText('XML Builder & CAESAR II',{exact:true})});
  const first=branches.getByRole('row').filter({has:page.getByRole('cell',{name:'100',exact:true})});
  const z=first.getByRole('cell').nth(3);
  const oldZ=(await z.innerText()).trim();
  await z.dblclick();
  await z.getByRole('spinbutton').fill('12345');
  await z.getByRole('spinbutton').press('Enter');
  await expect(branches).toContainText('Table edits applied to Canvas/MTO only.');
  await expect(z).toHaveText('12,345');
  await branches.getByRole('button',{name:'Undo Canvas batch'}).click();
  await expect(z).toHaveText(oldZ);
  await openCanvas.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await expect(pdf.locator('[data-annotation-type]')).toHaveCount(0);

  await page.getByRole('tab',{name:'Write'}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const archive=await readFile(await download.path());
  const zip=await JSZip.loadAsync(archive);
  expect(Buffer.from(await zip.file('original.pdf')!.async('uint8array'))).toEqual(source);
  const data=JSON.parse(await zip.file('engineering.json')!.async('text'));
  expect(data).toMatchObject({sourcePdfSha256:'sha256:'+createHash('sha256').update(source).digest('hex'),
    objects:[{origin:'vector',pageNumber:1,data:{points:[40,140,160,140]}}]});
  expect(data.objects[0].data.nodeElevations).toBeUndefined();

  const fresh=await browser.newContext({viewport:{width:1600,height:1050}});
  try {
    const restored=await fresh.newPage();
    await stubNativeFilePickers(restored);
    await restored.goto(new URL('./',page.url()).href);
    await restored.getByRole('tab',{name:'Write'}).click();
    await restored.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name:'engineering.pdfhub.zip',mimeType:'application/zip',buffer:archive,
    });
    const freshPdf=restored.getByRole('region',{name:'Normal PDF'});
    await expect(freshPdf.locator('[data-page="1"] canvas').first()).toBeVisible({timeout:30000});
    await openMtoTakeoff(restored);
    const m=restored.getByTestId('takeoff-inspector-tab');
    await expect(m.getByTestId('engineering-object-count')).toHaveText('1 Canvas/MTO objects');
    await expect(freshPdf.locator('[data-annotation-type]')).toHaveCount(0);
    await m.getByRole('checkbox',{name:/^Select /}).first().check();
    await m.getByRole('button',{name:'Publish checked geometry…'}).click();
    const review=m.getByRole('region',{name:'Publish preview'});
    await expect(review).toContainText('Publish 1 reviewed item');
    await expect(freshPdf.locator('[data-annotation-type]')).toHaveCount(0);
    await review.getByRole('button',{name:'Cancel publish'}).click();
    await expect(freshPdf.locator('[data-annotation-type]')).toHaveCount(0);
    await m.getByRole('button',{name:'Publish checked geometry…'}).click();
    await review.getByRole('button',{name:'Confirm Publish to PDF'}).click();
    await expect(m).toContainText('Selected items published to PDF.');
    await expect(freshPdf.locator('[data-annotation-type="perimeter-takeoff"]')).toHaveCount(1);
    await expect(m.getByTestId('engineering-object-count')).toHaveText('1 Canvas/MTO objects');
    // A PDF save only contains what was explicitly published.
    await restored.getByRole('tab',{name:'File'}).click();
    const [saved]=await Promise.all([restored.waitForEvent('download'),restored.getByRole('button',{name:'Save',exact:true}).click()]);
    const output=await PDFDocument.load(await readFile(await saved.path()));
    const annots=output.getPage(0).node.Annots()?.asArray()??[];
    expect(annots).toHaveLength(1);
    const written = output.context.lookup(annots[0],PDFDict);
    expect(written.get(PDFName.of('Subtype'))?.toString()).toBe('/Line'); // a two-vertex run is a native PDF Line
    const [x1,y1,x2,y2] = written.lookup(PDFName.of('L'),PDFArray).asArray().map(v=>(v as PDFNumber).asNumber());
    expect([Math.min(x1,x2), y1, Math.max(x1,x2), y2]).toEqual([40,260,160,260]);
  } finally { await fresh.close(); }
});


test('MTO Takeoff acquires only selected vector geometry on Benchmark Lab page 3',async ({page})=>{
  await page.setViewportSize({width:1600,height:1050});
  await page.goto('./');
  await page.getByRole('button',{name:'Open benchmark PDF',exact:true}).click();
  const index=page.getByRole('textbox',{name:/Page \d+ of 8/});
  await index.fill('3');
  await index.press('Enter');
  await expect(index).toHaveAccessibleName('Page 3 of 8');
  const takeoff=await openMtoTakeoff(page);
  await expect(takeoff.getByTestId('engineering-object-count')).toHaveText('0 Canvas/MTO objects');
  await expect(takeoff.getByRole('checkbox',{name:/^Select /})).toHaveCount(0);
  await takeoff.getByRole('button',{name:'Select drawing geometry',exact:true}).click();
  const sources=page.getByRole('region',{name:'Source Regions',exact:true});
  await expect(sources.getByTestId('source-region-page')).toBeVisible();
  await page.getByRole('button',{name:'Back to MTO Takeoff',exact:true}).click();
  await expect(takeoff.getByTestId('engineering-object-count')).toHaveText('0 Canvas/MTO objects');
  await takeoff.getByRole('button',{name:'Select drawing geometry',exact:true}).click();
  await expect(sources.getByTestId('source-region-page')).toBeVisible();
  await drawSourceRectangle(page,sources,[80,273,366,365],[842,595]);
  await sources.getByRole('button',{name:'Add selected geometry to MTO',exact:true}).click();
  await expect(takeoff).toBeVisible();
  await expect(takeoff.getByTestId('engineering-object-count')).not.toHaveText('0 Canvas/MTO objects');
  await takeoff.getByRole('checkbox',{name:/^Select /}).first().check();
  const exportChecked=takeoff.getByRole('button',{name:'Export checked rows as CSV',exact:true});
  await expect(exportChecked).toBeEnabled();
  const pendingDownload=page.waitForEvent('download');
  await exportChecked.click();
  const download=await pendingDownload;
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  const csv=(await readFile((await download.path())!,'utf8')).split(/\r?\n/);
  expect(csv[0]).toBe('Type,Label / Description,Count,Total Length,Total Area,Unit,Pages');
  expect(csv.filter(line=>line && !line.startsWith('TOTAL,')).slice(1)).toHaveLength(1);
  expect(csv[1]).toMatch(/,3$/);
  await expect(page.getByRole('region',{name:'Normal PDF'}).locator('[data-annotation-type]')).toHaveCount(0);
});
