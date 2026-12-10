import { expect, test } from '@playwright/test';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { measureViewportMotion } from './fixtures/viewportMotion';

test.use({ viewport: { width: 1440, height: 900 } });

test('retains a non-first active native note after Select page and partial delete', async ({ page },testInfo) => {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([400, 500]);
  const sourceNotes = [
    { name: 'First locked', x: 60, flags: 128 },
    { name: 'Only deletable', x: 170, flags: 0 },
    { name: 'Active locked', x: 280, flags: 128 },
  ];
  const refs = sourceNotes.map(({ name, x, flags }) => doc.context.register(doc.context.obj({
    Type: 'Annot', Subtype: 'Text', PDFHubType: PDFString.of('comment'),
    NM: PDFString.of(name), Contents: PDFString.of(name),
    Rect: [x, 280, x + 30, 300], P: sheet.ref, F: flags,
  })));
  sheet.node.set(PDFName.of('Annots'), doc.context.obj(refs));

  await stubNativeFilePickers(page);
  await page.goto('./');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await picker.setFiles({ name: 'synthetic-selection.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });

  const notes = page.locator('[data-page="1"] [data-annotation-type="comment"]');
  await expect(notes).toHaveCount(3);
  await notes.filter({ hasText: 'Active locked' }).click();
  const showMetadata = () => page.getByTitle('Metadata', { exact: true }).click();
  const metadataId = page.getByText('ID', { exact: true }).locator('xpath=following-sibling::div');
  await showMetadata();
  const activeId = await metadataId.innerText();
  expect(activeId).not.toBe('');

  await notes.filter({ hasText: 'First locked' }).click({ modifiers: ['Shift'] });
  await page.getByTitle('Style', { exact: true }).click();
  await page.getByTestId('bulk-annotation-appearance').getByRole('button', { name: 'Select page', exact: true }).click();
  await expect(page.getByTestId('bulk-annotation-appearance')).toContainText('3 annotations selected');
  await showMetadata();
  await expect(metadataId).toHaveText(activeId);

  await measureViewportMotion(page,testInfo,{pageNumber:1,label:'native-note-partial-delete',retainRaster:true},async()=>{
    await page.keyboard.press('Delete');
    await expect(notes).toHaveCount(2);
  });
  await expect(notes.filter({ hasText: 'Only deletable' })).toHaveCount(0);
  await expect(notes.filter({ hasText: 'First locked' })).toBeVisible();
  await expect(notes.filter({ hasText: 'Active locked' })).toBeVisible();
  await expect(metadataId).toHaveText(activeId);

  await measureViewportMotion(page,testInfo,{pageNumber:1,label:'native-note-undo',retainRaster:true},async()=>{
    await page.keyboard.press('Control+z');
    await expect(notes).toHaveCount(3);
    await expect(notes.filter({ hasText: 'Only deletable' })).toBeVisible();
  });
  await measureViewportMotion(page,testInfo,{pageNumber:1,label:'native-note-redo',retainRaster:true},async()=>{
    await page.keyboard.press('Control+Shift+z');
    await expect(notes).toHaveCount(2);
  });

  await page.getByRole('tab', { name: 'File' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(Buffer.from(chunk));
  const saved = await PDFDocument.load(Buffer.concat(chunks));
  const annots = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const savedNotes = annots.asArray().map((_, i) => {
    const root = annots.lookup(i, PDFDict);
    return root.lookup(PDFName.of('Contents'), PDFString, PDFHexString).decodeText();
  });
  expect(savedNotes.sort()).toEqual(['Active locked', 'First locked']);
});
