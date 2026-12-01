import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function downloadFrom(page: Page, name: string) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name, exact: true }).click(),
  ]);
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

test('Writer retains heading hierarchy, run styling and text across Edit, preview, DOCX, PDF and project reopen', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByRole('button', { name: 'Blank Doc', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Blank Document' });
  await dialog.getByLabel('Document name').fill('Writer fidelity control');
  await dialog.getByRole('button', { name: 'Create Writer document' }).click();
  await page.getByRole('button', { name: 'Writer Box', exact: true }).click();
  await page.getByTestId('writer-blank-page-canvas').first().click({ position: { x: 120, y: 135 } });
  const box = page.locator('[data-writer-v2-element-id]').first();
  const editor = page.getByLabel('Writer rich text inline editor');
  if (!(await editor.isVisible())) await box.dblclick({ position: { x: 20, y: 15 } });
  await expect(editor).toBeVisible();
  await editor.focus();
  await editor.press('Control+A');
  await editor.press('Backspace');
  await editor.evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/html', [
      '<h1>Introduction</h1><h2>Objective</h2>',
      '<p style="text-align:justify">Inspect the sample and retain the <span style="background-color:#ffff00;font-family:Georgia"><strong><span>REF-CONTROL</span></strong></span> marker across formats.</p>',
      '<h3><span style="color:#7f1d1d;font-size:15px">Verification</span></h3>',
      '<p>Record the output without using Print.</p>',
    ].join(''));
    data.setData('text/plain', 'Introduction\nObjective\nInspect the sample and retain the REF-CONTROL marker across formats.\nVerification\nRecord the output without using Print.');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const editH1 = editor.getByRole('heading', { level: 1, name: 'Introduction' });
  const editH2 = editor.getByRole('heading', { level: 2, name: 'Objective' });
  await expect(editH1).toHaveCSS('font-size', '18px');
  await expect(editH2).toHaveCSS('font-size', '14px');
  await expect(editH1).toHaveCSS('font-weight', '700');
  const editParagraph = editor.locator('p').filter({ hasText: 'Inspect the sample' });
  await expect(editParagraph).toHaveCSS('margin-bottom', '4px');
  const editParagraphHeight = await editParagraph.evaluate(el => el.getBoundingClientRect().height);
  await page.keyboard.press('Control+Enter');

  const display = box.locator('[data-writer-v2-display-content]');
  await expect(display.getByRole('heading', { level: 1 })).toHaveCSS('font-size', '18px');
  await expect(display.getByRole('heading', { level: 2 })).toHaveCSS('font-size', '14px');
  await expect(display.getByRole('heading', { level: 1 })).toHaveCSS('font-weight', '700');
  const highlighted = display.locator('span[style*="background-color"]').filter({ hasText: 'REF-CONTROL' });
  await expect(highlighted).toHaveCSS('background-color', 'rgb(255, 255, 0)');
  await expect(highlighted).toHaveCSS('font-family', 'Georgia');
  const previewParagraph = display.locator('p').filter({ hasText: 'Inspect the sample' });
  await expect(previewParagraph).toHaveCSS('text-align', 'justify');
  await expect(previewParagraph).toHaveCSS('margin-bottom', '4px');
  expect(await previewParagraph.evaluate(el => el.getBoundingClientRect().height)).toBeCloseTo(editParagraphHeight, 0);
  expect(await display.evaluate(el => el.scrollWidth <= el.parentElement!.clientWidth)).toBe(true);

  // Give the fixture enough room for all five blocks; don't silently accept
  // a clipping warning or alter the app's export guard.
  const bounds = (await box.boundingBox())!;
  await expect(box.getByTestId('writer-v2-resize-handle-s')).toBeVisible();
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height - 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 145, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await box.boundingBox())!.height).toBeGreaterThan(bounds.height + 80);

  const docx = await downloadFrom(page, 'DOCX');
  const wordXml = await (await JSZip.loadAsync(docx.bytes)).file('word/document.xml')!.async('text');
  const paragraphs = wordXml.match(/<w:p>[\s\S]*?<\/w:p>/g) ?? [];
  const heading = (label: string) => paragraphs.find(p => p.includes(`>${label}<`)) ?? '';
  expect(heading('Introduction')).toContain('w:val="Heading1"');
  expect(heading('Introduction')).toContain('<w:sz w:val="36"');
  expect(heading('Introduction')).not.toContain('<w:b w:val="false"');
  expect(heading('Objective')).toContain('w:val="Heading2"');
  expect(heading('Objective')).toContain('<w:sz w:val="28"');
  expect(heading('Verification')).toContain('w:val="Heading3"');
  expect(heading('Verification')).toContain('<w:sz w:val="30"');
  expect(wordXml).toContain('w:fill="FFFF00"');
  expect(wordXml).toContain('w:ascii="Georgia"');
  expect(wordXml).toContain('w:val="both"');

  const output = await downloadFrom(page, 'Flatten');
  const parsed = await getDocument({ data: Uint8Array.from(output.bytes) }).promise;
  try {
    expect(parsed.numPages).toBe(1);
    const sheet = await parsed.getPage(1);
    const viewport = sheet.getViewport({ scale: 1 });
    expect(viewport.width).toBeCloseTo(595.28, 0);
    expect(viewport.height).toBeCloseTo(841.89, 0);
    const content = await sheet.getTextContent();
    const items = content.items.filter(item => 'str' in item);
    expect(items.find(item => item.str === 'Introduction')?.height).toBeCloseTo(18, 0);
    expect(items.find(item => item.str === 'Objective')?.height).toBeCloseTo(14, 0);
    expect(items.find(item => item.str === 'Verification')?.height).toBeCloseTo(15, 0);
    const extractedText = items.map(item => item.str).join(' ').replace(/\s+/g, ' ');
    expect(extractedText).toContain('Inspect the sample and retain the REF-CONTROL marker across formats.');
    expect(extractedText).toContain('Record the output without using Print.');
  } finally {
    await parsed.destroy();
  }

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Export PDF/A', exact: true })).toHaveCount(0);
  const project = await downloadFrom(page, 'Save Writer Project');
  expect(project.name).toMatch(/\.pdfhub\.zip$/);
  await page.reload();
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByLabel('Import editable Writer project or PDF').setInputFiles({
    name: project.name, mimeType: 'application/zip', buffer: project.bytes,
  });
  await expect(page.getByTestId('writer-blank-document-title')).toHaveText('Writer fidelity control');
  await expect(page.locator('[data-writer-v2-display-content]').getByRole('heading', { level: 1 })).toHaveCSS('font-size', '18px');
});
