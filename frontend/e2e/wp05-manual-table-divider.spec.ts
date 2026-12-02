import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1480, height: 1340 } });

test('manual divider rejects crossed rules and verifies distinct complete grids', async ({ page }) => {
  test.setTimeout(100_000);
  const raster = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1000; canvas.height = 1160;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = ctx.strokeStyle = '#000'; ctx.lineWidth = 4; ctx.font = 'bold 29px Arial';
    function grid(xs: number[], ys: number[], texts: string[][]) {
      for (const x of xs) { ctx.beginPath(); ctx.moveTo(x,ys[0]); ctx.lineTo(x,ys.at(-1)!); ctx.stroke(); }
      for (const y of ys) { ctx.beginPath(); ctx.moveTo(xs[0],y); ctx.lineTo(xs.at(-1)!,y); ctx.stroke(); }
      for (const [r, row] of texts.entries()) for (const [c, text] of row.entries()) {
        ctx.fillText(text, xs[c] + 20, ys[r] + 43);
      }
    }
    grid([110,450,900], [140,240,350], [['TAG','SERVICE'],['VALVE','STEAM']]);
    grid([110,365,635,900], [480,585,690], [['SIZE','MATERIAL','GRADE'],['SMALL','STEEL','ALPHA']]);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  const pdf = await PDFDocument.create();
  const img = await pdf.embedPng(Buffer.from(raster, 'base64'));
  pdf.addPage([500,580]).drawImage(img,{x:0,y:0,width:500,height:580});
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [pick] = await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await pick.setFiles({name:'divider-grid.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();
  await page.getByRole('button',{name:'OCR',exact:true}).click();
  await page.getByRole('tab',{name:'Annotate'}).click();
  await page.getByRole('button',{name:'More',exact:true}).click();
  await page.getByRole('menuitem',{name:/OCR Area/}).click();
  const b = await page.locator('[data-page="1"]').getByTestId('writer-overlay-capture').boundingBox();
  if (!b) throw new Error('Selection surface not found');
  await page.mouse.move(b.x + b.width * 85/1000,b.y + b.height * 115/1160);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 925/1000,b.y + b.height * 715/1160,{steps:8});
  await page.mouse.up();
  await page.getByTestId('ocr-document-region-mode-picker').getByRole('button',{name:'text',exact:true}).click();
  await page.getByTestId('ocr-region-select').click();
  await page.getByTestId('ocr-structure-kind').selectOption('table');
  await page.getByTestId('ocr-region-run').click();
  await page.getByRole('button',{name:'Split with a manual divider'}).click({timeout:65000});
  const editor = page.getByRole('region',{name:'Manual table divider'});
  const source = editor.getByRole('img',{name:'Original crop with manual table divider'});
  const sourceBox = await source.boundingBox();
  if (!sourceBox) throw new Error('Source crop unavailable');
  await source.click({position:{x:sourceBox.width/2,y:sourceBox.height*.3}});
  await editor.getByRole('button',{name:'Read both sections'}).click();
  await expect(editor.getByRole('alert')).toContainText('Divider crosses printed ink',{timeout:40000});
  await source.click({position:{x:sourceBox.width/2,y:sourceBox.height*.5}});
  await expect(editor.getByRole('alert')).toHaveCount(0);
  await editor.getByRole('button',{name:'Read both sections'}).click();
  const first = editor.getByRole('region',{name:'Table section 1'});
  const second = editor.getByRole('region',{name:'Table section 2'});
  await expect(first.getByRole('cell')).toHaveCount(4,{timeout:65000});
  await expect(second.getByRole('cell')).toHaveCount(6);
  await expect(first).toContainText('STEAM');
  await expect(second).toContainText('STEEL');
  await expect(editor.getByTestId('ocr-structure-download')).toHaveCount(0);
  await second.getByRole('button',{name:/STEEL/}).click();
  await expect(second.getByRole('img',{name:'Exact source field'})).toBeVisible();
  const sourceY = Number((await second.getByRole('img',{name:'Exact source field'}).getAttribute('viewBox'))?.split(' ')[1]);
  const cutY = Number(await editor.getByTestId('ocr-table-divider-line').getAttribute('y1'));
  expect(sourceY).toBeGreaterThan(cutY);
  // Moving the boundary invalidates the previous cell-to-source mapping.
  await editor.getByRole('slider').press('ArrowDown');
  await expect(first).toHaveCount(0);
  await expect(second).toHaveCount(0);
});
