import { test, expect, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import JSZip from 'jszip';
import type { WriterElementV2 } from '../src/core/writer-v2/types';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const caption = 'FIGURE-CAPTION-CONTROL: pump layout';

async function download(page: Page, name: string) {
  const [out] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return readFile(await out.path());
}

test('DOCX keeps a captioned Writer image on one page without distorting it', async ({ page }, info) => {
  test.setTimeout(55000);
  await page.setViewportSize({ width: 1500, height: 1020 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await button(page, 'Blank Doc').click();
  await button(page, 'Create Writer document').click();
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 800; canvas.height = 400;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ad2078'; context.fillRect(0, 0, 800, 400);
    context.strokeStyle = '#ffffff'; context.lineWidth = 12;
    context.strokeRect(170, 100, 460, 200);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByLabel('Insert image into blank Writer document').setInputFiles({
    name: 'pump-layout.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64'),
  });
  const picture = page.locator('[data-writer-v2-element-id]').first();
  await expect(picture).toBeVisible();
  await picture.click({ position: { x: 25, y: 25 } });
  const input = page.getByRole('textbox', { name: 'DOCX image caption' });
  await expect(input).toBeVisible();
  await input.fill(caption);
  await input.press('Enter');
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const source = await JSZip.loadAsync(await download(page, 'Save Writer Project'));
  const elements = JSON.parse(await source.file('writer-elements.json')!.async('string')) as WriterElementV2[];
  expect(elements).toHaveLength(1);
  expect(elements[0].imageCaption).toBe(caption);

  // The figure could fit just above a page break, but the figure plus
  // caption couldn't. Use a synthetic source without app-private seams.
  const figure = { ...elements[0], rect: { x: 72, y: 24, width: 400, height: 200 } };
  const lines = Array.from({ length: 27 }, (_, i) => `BODY-BEFORE-FIGURE-${i + 1}`);
  const body: WriterElementV2 = {
    ...elements[0], id: 'boundary-control', rect: { x: 72, y: 233, width: 440, height: 535 },
    type: 'richTextBox', plainText: lines.join('\n'), imageAssetId: undefined, imageCaption: undefined, assetIds: [],
    editorStateJson: JSON.stringify({ root: { type: 'root', children: [{
      type: 'paragraph', style: 'line-height:18pt;margin-top:0pt;margin-bottom:0pt',
      children: [{ type: 'text', text: lines.join('\n'), format: 0 }],
    }] } }),
  };
  source.file('writer-elements.json', JSON.stringify([body, figure]));
  const manifest = JSON.parse(await source.file('manifest.json')!.async('string'));
  manifest.counts.writerElements = 2;
  source.file('manifest.json', JSON.stringify(manifest));
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByLabel('Import editable Writer project or PDF').setInputFiles({
    name: 'captioned-figure.pdfhub.zip', mimeType: 'application/zip', buffer: await source.generateAsync({ type: 'nodebuffer' }),
  });
  await expect(page.locator('[data-writer-v2-element-id]')).toHaveCount(2);
  const docxBytes = await download(page, 'DOCX');
  const pkg = await JSZip.loadAsync(docxBytes);
  const xml = await pkg.file('word/document.xml')!.async('string');
  const paras = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)!;
  const figureIndex = paras.findIndex(value => value.includes('<w:drawing>'));
  expect(figureIndex).toBeGreaterThan(0);
  expect(paras[figureIndex]).toContain('<w:keepNext');
  expect(paras[figureIndex]).toContain('pump-layout.png');
  expect(paras[figureIndex + 1]).toContain(caption);
  expect(paras[figureIndex + 1]).toContain('<w:keepLines');
  expect(paras[figureIndex + 1]).not.toContain('<w:keepNext');
  const extent = paras[figureIndex].match(/<wp:extent cx="(\d+)" cy="(\d+)"\s*\/>/)!;
  expect(+extent[1] / +extent[2]).toBeCloseTo(2, 2);
  expect(+extent[1] / 12700).toBeCloseTo(400, 0);
  expect(xml.match(/FIGURE-CAPTION-CONTROL/g)).toHaveLength(1);
  await writeFile(info.outputPath('captioned.docx'), docxBytes);
  pkg.file('word/document.xml', xml.replace(paras[figureIndex], paras[figureIndex].replace(/<w:keepNext[^>]*\/>/, '')));
  await writeFile(info.outputPath('without-keep-next.docx'), await pkg.generateAsync({ type: 'nodebuffer' }));
});
