import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import type { StructuredDraft } from '../src/core/ocr/structured/ocrStructuredDraft';
test.use({ viewport: { width: 1480, height: 1340 } });

async function runDraft(page: Page, kind: 'table' | 'questions', crop: [number, number, number, number]) {
  const raster = await page.evaluate(kind => {
    const canvas = document.createElement('canvas');
    canvas.width = 1000;
    canvas.height = 1160;
    const c = canvas.getContext('2d')!;
    c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height);
    c.fillStyle = '#000'; c.strokeStyle = '#000'; c.lineWidth = 3;
    c.font = 'bold 29px Arial';
    if (kind === 'table') {
      for (const x of [143,386,643,888]) {
        c.beginPath(); c.moveTo(x,181); c.lineTo(x,659); c.stroke();
      }
      for (const y of [181,280,417,523,659]) {
        c.beginPath(); c.moveTo(143,y); c.lineTo(888,y); c.stroke();
      }
      for (const [r, row] of [['TAG','SERVICE','MATERIAL'],['VALVE','STEAM','STEEL'],['B21','WATER','COPPER'],['C32','DRAIN','BRASS']].entries()) {
        for (const [col,text] of row.entries()) c.fillText(text, [158,402,660][col], [223,345,478,588][r]);
      }
    } else {
      const positions = [118,311,505,698];
      c.font = 'bold 26px Arial';
      for (const [i, n] of [61,62,63].entries()) {
        const y = [156,331,515][i];
        c.fillText(n + '.', 83, y);
        c.fillText('Select the correctly labeled assembly.', 134, y);
        for (const [j, letter] of ['a','b','c','d'].entries()) {
          if (n === 62 && letter === 'c') continue;
          c.fillText('('+letter+')',positions[j],y+76);
          c.fillText((n === 61 ? ['6.2 h','62 h','-6.2 h','28 h'] : ['ALPHA','BETA','GAMMA','DELTA'])[j],positions[j]+55,y+76);
        }
      }
    }
    return canvas.toDataURL('image/png').split(',')[1]!;
  }, kind);
  const pdf = await PDFDocument.create();
  const img = await pdf.embedPng(Buffer.from(raster, 'base64'));
  pdf.addPage([500, 580]).drawImage(img, { x:0, y:0, width:500, height:580 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [pick] = await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await pick.setFiles({ name:'structure-test.pdf', mimeType:'application/pdf', buffer:Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();
  await page.getByRole('button',{name:'OCR',exact:true}).click();
  await page.getByRole('tab',{name:'Annotate'}).click();
  await page.getByRole('button',{name:'More',exact:true}).click();
  await page.getByRole('menuitem',{name:/OCR Area/}).click();
  const b = await page.locator('[data-page="1"]').getByTestId('writer-overlay-capture').boundingBox();
  if (!b) throw new Error('Selection surface not found');
  await page.mouse.move(b.x + b.width*crop[0]/1000,b.y + b.height*crop[1]/1160);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width*crop[2]/1000,b.y + b.height*crop[3]/1160,{steps:8});
  await page.mouse.up();
  await page.getByTestId('ocr-document-region-mode-picker').getByRole('button',{name:'text',exact:true}).click();
  await page.getByTestId('ocr-region-select').click();
  await page.getByTestId('ocr-structure-kind').selectOption(kind);
  await page.getByTestId('ocr-region-run').click();
  await expect(page.getByTestId('ocr-structured-draft')).toBeVisible({timeout:65000});
  await expect(page.getByRole('img',{name:/Original selected crop/})).toBeVisible();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('ocr-structure-download').click()]);
  const stream=await download.createReadStream();
  if (!stream) throw new Error('No downloaded JSON');
  const parts: Buffer[]=[];
  for await(const part of stream) parts.push(Buffer.from(part));
  const draft = JSON.parse(Buffer.concat(parts).toString('utf8')) as StructuredDraft & { certainty: string; pageNumber: number };
  expect(draft.certainty).toBe('review-required');
  expect(draft.pageNumber).toBe(1);
  return draft;
}
test('ruled table drafts preserve cell ownership and leave source review explicit', async({page})=>{
  test.setTimeout(100000);
  const draft=await runDraft(page,'table',[128,164,905,674]);
  if (draft.kind !== 'table') throw new Error('Unexpected layout');
  expect(draft.rows.map(row=>row.map(c=>c.text))).toEqual([
    ['TAG','SERVICE','MATERIAL'],['VALVE','STEAM','STEEL'],['B21','WATER','COPPER'],['C32','DRAIN','BRASS'],
  ]);
  const label=page.getByRole('button',{name:/Row 3, column 2: WATER/});
  await label.click();
  await expect(page.getByRole('img',{name:/Original selected crop/}).locator('rect')).toHaveCount(1);
  await expect(page.getByTestId('ocr-field-evidence')).toContainText('Original crop read');
  await expect(page.getByTestId('ocr-field-evidence')).toContainText('Cleaned crop read');
  await expect(page.getByRole('img',{name:'Exact source field'})).toBeVisible();
});
test('numbered question draft withholds a row when one printed label is missing', async({page})=>{
  test.setTimeout(100000);
  const draft=await runDraft(page,'questions',[80,117,918,636]);
  if (draft.kind !== 'questions') throw new Error('Unexpected layout');
  expect(draft.questions.map(q=>[q.number,q.options?.map(o=>o.label)])).toEqual([
    [61,['a','b','c','d']],[62,undefined],[63,['a','b','c','d']],
  ]);
  await expect(page.getByText('Choices unresolved. No options were attached.')).toHaveCount(1);
  const control = draft.questions[0].options?.find(o => o.label === 'b');
  expect(control?.evidence?.outcome).toBe('agreement');
  expect(control?.text?.replace(/\s/gu, '')).toBe('62h');
  // A signed decimal is not allowed to silently become a positive integer.
  const sign = draft.questions[0].options?.find(o => o.label === 'c');
  if (sign?.text) expect(sign.text.replace(/\s/gu, '')).toMatch(/^[−-]6\.2h$/u);
});
