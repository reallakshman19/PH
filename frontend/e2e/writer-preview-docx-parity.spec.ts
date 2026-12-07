import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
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

test('Word-style clipboard and running headers survive edit, exports and project reopen', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByRole('button', { name: 'Blank Doc', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Blank Document' });
  await dialog.getByLabel('Document name').fill('Word style control');
  await dialog.getByRole('button', { name: 'Create Writer document' }).click();
  await page.getByTestId('writer-blank-document-page-setup-button').click();
  const setup = page.getByRole('dialog', { name: 'Blank document page setup' });
  await setup.getByRole('textbox', { name: 'Running header' }).fill('Operations Handbook | Revision 3');
  await setup.getByLabel('Header alignment').selectOption('center');
  await setup.getByLabel('Rule color').fill('#4872af');
  await setup.getByRole('button', { name: 'Apply' }).click();
  await page.getByTestId('writer-blank-document-add-page-button').click();
  await expect(page.getByTestId('writer-running-header')).toHaveCount(2);
  for (const header of await page.getByTestId('writer-running-header').all()) {
    await expect(header).toHaveText('Operations Handbook | Revision 3');
    await expect(header).toHaveCSS('border-bottom-style', 'solid');
    await expect(header).toHaveCSS('border-bottom-color', 'rgb(72, 114, 175)');
    await expect(header).toHaveCSS('text-align', 'center');
  }
  await page.getByRole('button', { name: 'Writer Box', exact: true }).click();
  await page.getByTestId('writer-blank-page-canvas').first().click({ position: { x: 110, y: 135 } });
  const box = page.locator('[data-writer-v2-element-id]').first();
  const editor = page.getByLabel('Writer rich text inline editor');
  if (!(await editor.isVisible())) await box.dblclick({ position: { x: 20, y: 15 } });
  await expect(editor).toBeVisible();
  await editor.press('Control+A');
  await editor.press('Backspace');
  await editor.evaluate(el => {
    const data = new DataTransfer();
    data.setData('text/html', `<html><head><style><!--
      p.MsoHeading1 { color:#000000; font-family:Georgia; font-size:12pt; font-variant:small-caps; text-decoration:none; font-weight:normal; margin-bottom:8pt; letter-spacing:-1pt }
      p.MsoNormal { margin:0 8pt 10pt 6pt; text-indent:9pt; line-height:150%; text-align:justify; font-size:11pt; font-family:Arial }
    --></style></head><body><!--StartFragment-->
      <p class="MsoHeading1"><a name="_Toc123"><span>Scope of work</span></a></p>
      <p class="MsoNormal">Follow the <span style="background-color:yellow"><strong><span>reference</span></strong></span> before opening the service cover. Compare the current drawing and the issued revision. Record each finding in the daily log and mark any unresolved notes for the next review.</p>
      <h4>Notes</h4>
    <!--EndFragment--></body></html>`);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const sourceHeading = editor.getByRole('heading', { name: 'Scope of work' }).locator('[data-lexical-text]');
  await expect(sourceHeading).toHaveCSS('font-size', '12px');
  await expect(sourceHeading).toHaveCSS('font-variant-caps', 'small-caps');
  await expect(sourceHeading).toHaveCSS('color', 'rgb(0, 0, 0)');
  await expect(sourceHeading).toHaveCSS('text-decoration-line', 'none');
  await expect(sourceHeading).toHaveCSS('font-weight', '400');
  await expect(sourceHeading).toHaveCSS('letter-spacing', '-1px');
  await expect(editor.locator('h1 a')).toHaveCount(0);
  const editPara = editor.locator('p').filter({ hasText: 'Follow the' });
  await expect(editPara).toHaveCSS('text-indent', '9px');
  await expect(editPara).toHaveCSS('margin-bottom', '10px');
  const editRows = await measureWordRows(editPara);
  expect(editRows.length).toBeGreaterThan(3);
  await page.keyboard.press('Control+Enter');
  const preview = box.locator('[data-writer-v2-display-content]');
  const previewPara = preview.locator('p').filter({ hasText: 'Follow the' });
  await expect(previewPara).toHaveCSS('margin-bottom', '10px');
  expect(await measureWordRows(previewPara)).toEqual(editRows);
  await expect(preview.locator('span[style*="font-variant-caps"]')).toHaveCSS('font-variant-caps', 'small-caps');
  await expect(preview.getByText('reference')).toHaveCSS('font-weight', '700');
  const displayHighlight = preview.locator('span[style*="background-color"]').filter({ hasText: 'reference' });
  await expect(displayHighlight).toHaveCSS('background-color', 'rgb(255, 255, 0)');

  const bounds = (await box.boundingBox())!;
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height - 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 161, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await box.boundingBox())!.height).toBeGreaterThan(bounds.height + 80);

  const docx = await downloadFrom(page, 'DOCX');
  const zip = await JSZip.loadAsync(docx.bytes);
  const body = await zip.file('word/document.xml')!.async('text');
  const headerPath = Object.keys(zip.files).find(name => /^word\/header\d+\.xml$/.test(name));
  expect(headerPath).toBeTruthy();
  const header = await zip.file(headerPath!)!.async('text');
  expect(header).toContain('Operations Handbook | Revision 3');
  expect(header).toContain('<w:bottom');
  expect(header).toContain('w:color="4872af"');
  expect(header).toContain('<w:jc w:val="center"');
  expect(body).toContain('<w:spacing w:val="-20"');
  expect(body).toContain('<w:headerReference w:type="default"');
  expect(body).not.toContain('Operations Handbook');
  expect(body).toContain('<w:smallCaps');
  expect(body).toContain('<w:color w:val="000000"');
  expect(body).toContain('w:after="200"');
  expect(body).toContain('w:line="360"');
  expect(body).toContain('w:firstLine="180"');
  expect(body).toContain('w:val="Heading4"');
  expect(body).toContain('w:fill="FFFF00"');

  const output = await downloadFrom(page, 'Flatten');
  const parsed = await getDocument({ data: Uint8Array.from(output.bytes) }).promise;
  try {
    expect(parsed.numPages).toBe(2);
    for (const no of [1, 2]) {
      const sheet = await parsed.getPage(no);
      const items = (await sheet.getTextContent()).items.filter(item => 'str' in item);
      const headerText = items.find(item => item.str.includes('Operations Handbook'));
      expect(headerText?.transform[5]).toBeGreaterThan(800);
      expect(headerText!.transform[4] + headerText!.width / 2).toBeCloseTo(595.28 / 2, 0);
      if (no === 2) continue;
      const operators = await sheet.getOperatorList();
      expect(operators.argsArray.some((args, index) => operators.fnArray[index] === OPS.setCharSpacing
        && args[0] === -1)).toBe(true);
      expect(items.find(item => item.str === 'Notes')?.height).toBeCloseTo(13, 0);
      const rows = new Map<number, { text: string; right: number; left: number }>();
      const titleY = items.find(item => item.str === 'S')!.transform[5];
      const title = items.filter(item => item.transform[5] === titleY);
      expect(title.map(item => item.str).join('')).toBe('Scope of work');
      expect(title.find(item => item.str === 'S')?.height).toBeCloseTo(12, 1);
      expect(title.find(item => item.str.includes('cope'))?.height).toBeCloseTo(9.6, 1);
      const notesY = items.find(item => item.str === 'Notes')!.transform[5];
      for (const item of items) {
        const py = item.transform[5];
        if (py >= titleY || py <= notesY || !item.str.trim()) continue;
        const previous = rows.get(py);
        rows.set(py, {
          text: (previous?.text ?? '') + item.str,
          right: Math.max(previous?.right ?? 0, item.transform[4] + item.width),
          left: Math.min(previous?.left ?? Infinity, item.transform[4]),
        });
      }
      const lines = [...rows.values()];
      expect(lines.length).toBeGreaterThan(3);
      expect(lines.map(line => line.text).join(' ')).toContain('next review.');
      for (const line of lines.slice(1, -1)) expect(line.right).toBeCloseTo(lines[0].right, 0);
      expect(lines[0].left - lines[1].left).toBeCloseTo(9, 0);
      expect(lines.at(-1)!.right).toBeLessThan(lines[0].right - 3);
    }
  } finally {
    await parsed.destroy();
  }
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const project = await downloadFrom(page, 'Save Writer Project');
  await page.reload();
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByLabel('Import editable Writer project or PDF').setInputFiles({
    name: project.name, mimeType: 'application/zip', buffer: project.bytes,
  });
  await expect(page.getByTestId('writer-running-header')).toHaveCount(2);
  await expect(page.getByTestId('writer-running-header').last()).toHaveText('Operations Handbook | Revision 3');
  await expect(page.getByTestId('writer-running-header').last()).toHaveCSS('text-align', 'center');
  await expect(page.locator('span[style*="font-variant-caps"]').filter({ hasText: 'Scope of work' })).toHaveCSS('font-variant-caps', 'small-caps');
  await page.locator('[data-writer-v2-element-id]').first().dblclick({ position: { x: 20, y: 15 } });
  await expect(editor.locator('p').filter({ hasText: 'Follow the' })).toHaveCSS('margin-bottom', '10px');
  await page.keyboard.press('Escape');
  await page.getByTestId('writer-blank-document-page-setup-button').click();
  await setup.getByLabel('Show header rule').uncheck();
  await setup.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByTestId('writer-running-header').last()).toHaveCSS('border-bottom-width', '0px');
  await page.getByTestId('writer-blank-document-page-setup-button').click();
  await setup.getByRole('textbox', { name: 'Running header' }).clear();
  await setup.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByTestId('writer-running-header')).toHaveCount(0);
});

async function measureWordRows(locator: import('@playwright/test').Locator) {
  return locator.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const rows = new Map<number, string>();
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (const match of (node.textContent ?? '').matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const y = Math.round(range.getBoundingClientRect().top);
        rows.set(y, `${rows.get(y) ?? ''} ${match[0]}`.trim());
      }
    }
    return [...rows].sort(([a], [b]) => a - b).map(([, row]) => row);
  });
}

test('Word tab markers remain editable and Box can fit the section to page width', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByRole('button', { name: 'Blank Doc', exact: true }).click();
  await page.getByRole('button', { name: 'Create Writer document' }).click();
  await page.getByRole('button', { name: 'Writer Box', exact: true }).click();
  await page.getByTestId('writer-blank-page-canvas').first().click({ position: { x: 115, y: 135 } });
  const box = page.locator('[data-writer-v2-element-id]').first();
  const editor = page.getByLabel('Writer rich text inline editor');
  if (!(await editor.isVisible())) await box.dblclick({ position: { x: 20, y: 15 } });
  await editor.press('Control+A');
  await editor.press('Backspace');
  await editor.evaluate(el => {
    const data = new DataTransfer();
    data.setData('text/html', '<p style="tab-stops:left 40pt;font-family:Arial;font-size:11pt">1.2<span style="mso-tab-count:1">&nbsp;</span>Numbered objective</p>');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const pos = (locator: import('@playwright/test').Locator) => locator.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (walker.currentNode.textContent !== 'Numbered objective') continue;
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      return range.getBoundingClientRect().left - el.getBoundingClientRect().left;
    }
    return -1;
  });
  const paragraph = editor.locator('p').filter({ hasText: 'Numbered objective' });
  await expect(paragraph.locator('.writer-v2-editor-tab')).toHaveCSS('display', 'inline-block');
  expect(await paragraph.evaluate(el => el.textContent)).toContain('1.2\tNumbered objective');
  const editPosition = await pos(paragraph);
  expect(editPosition).toBeCloseTo(40, 0);
  await editor.press('Control+Enter');
  const initialWidth = (await box.boundingBox())!.width;
  await page.getByRole('button', { name: 'Writer Box options', exact: true }).click();
  await page.getByRole('button', { name: 'Fit to page width' }).click();
  await expect.poll(async () => (await box.boundingBox())!.width).toBeGreaterThan(initialWidth + 170);
  await page.getByRole('button', { name: 'Writer Box options', exact: true }).click();
  const preview = box.locator('[data-writer-v2-display-content] p').filter({ hasText: 'Numbered objective' });
  expect(await pos(preview)).toBeCloseTo(editPosition, 0);
  const docx = await downloadFrom(page, 'DOCX');
  const xml = await (await JSZip.loadAsync(docx.bytes)).file('word/document.xml')!.async('text');
  expect(xml).toContain('<w:tab/>');
  expect(xml).toContain('<w:tab w:val="left" w:pos="800"');
  const output = await downloadFrom(page, 'Flatten');
  const parsed = await getDocument({ data: Uint8Array.from(output.bytes) }).promise;
  try {
    const items = (await (await parsed.getPage(1)).getTextContent()).items.filter(item => 'str' in item);
    const number = items.find(item => item.str === '1.2');
    const text = items.find(item => item.str.startsWith('Numbered'));
    expect(text!.transform[4] - number!.transform[4]).toBeCloseTo(40, 0);
  } finally {
    await parsed.destroy();
  }
});

test('Writer preserves a paragraph tab list through re-edit, project reopen, DOCX and direct PDF', async ({ page }) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByRole('button', { name: 'Blank Doc', exact: true }).click();
  await page.getByLabel('Document name').fill('Paragraph tab benchmark');
  await page.getByRole('button', { name: 'Create Writer document' }).click();
  await page.getByRole('button', { name: 'Writer Box', exact: true }).click();
  await page.getByTestId('writer-blank-page-canvas').first().click({ position: { x: 115, y: 135 } });
  const box = page.locator('[data-writer-v2-element-id]').first();
  const editor = page.getByLabel('Writer rich text inline editor');
  if (!(await editor.isVisible())) await box.dblclick({ position: { x: 20, y: 15 } });
  await editor.press('Control+A');
  await editor.press('Backspace');
  const tab = '<span style="mso-tab-count:1">&nbsp;</span>';
  await editor.evaluate((el, html) => {
    const data = new DataTransfer();
    data.setData('text/html', html);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, [
    `<p style="font-family:Arial;font-size:11pt;tab-stops:left 40pt left 98pt">1.2${tab}<strong>First</strong>${tab}<strong>Second</strong></p>`,
    `<p style="font-family:Arial;font-size:11pt;tab-stops:clear 36pt right dotted 318pt bar 340pt">2.1${tab}<strong>Right edge</strong></p>`,
    `<p style="font-family:Arial;font-size:11pt;tab-stops:center 125pt decimal 244pt">3.1${tab}<strong>Centered</strong>${tab}<strong>12.50</strong></p>`,
  ].join(''));
  await expect(editor.locator('.writer-v2-editor-tab')).toHaveCount(5);
  await editor.press('Control+Enter');
  await page.getByRole('button', { name: 'Writer Box options', exact: true }).click();
  await page.getByRole('button', { name: 'Fit to page width' }).click();
  await expect.poll(async () => (await box.boundingBox())!.width).toBeGreaterThan(440);
  await page.getByRole('button', { name: 'Writer Box options', exact: true }).click();
  const preview = box.locator('[data-writer-v2-display-content]');

  const positions = (root: import('@playwright/test').Locator) => root.evaluate(el => {
    const result: Record<string, number> = {};
    for (const p of el.querySelectorAll('p')) {
      const left = p.getBoundingClientRect().left;
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const text = node.textContent ?? '';
        if (!['First', 'Second', 'Right edge', 'Right edge updated', 'Centered', '12.50'].includes(text)) continue;
        const r = document.createRange();
        r.selectNodeContents(node);
        const box = r.getBoundingClientRect();
        let anchor = box.left;
        if (text.startsWith('Right edge')) anchor = box.right;
        if (text === 'Centered') anchor = (box.left + box.right) / 2;
        if (text === '12.50') {
          r.setStart(node, 2); r.setEnd(node, 2);
          anchor = r.getBoundingClientRect().left;
        }
        result[text.startsWith('Right edge') ? 'Right edge' : text] = Math.round(anchor - left);
      }
    }
    return result;
  });
  const expected = { First: 40, Second: 98, 'Right edge': 318, Centered: 125, '12.50': 244 };
  await expect.poll(() => positions(preview)).toEqual(expected);
  await expect(preview.locator('[data-writer-tab-leader="dot"]')).toHaveCount(1);
  await expect(preview.locator('[data-writer-tab-bars]')).toHaveCount(1);
  await box.dblclick({ position: { x: 14, y: 14 } });
  await expect.poll(() => positions(editor)).toEqual(expected);
  await editor.getByText('Right edge', { exact: true }).click();
  await editor.press('End');
  await page.keyboard.type(' updated');
  await expect(editor.getByText('Right edge updated', { exact: true })).toBeVisible();
  await expect.poll(() => positions(editor)).toEqual(expected);
  await editor.press('Control+Enter');

  const docx = await downloadFrom(page, 'DOCX');
  const xml = await (await JSZip.loadAsync(docx.bytes)).file('word/document.xml')!.async('text');
  expect(xml.match(/<w:tab\/>/g)).toHaveLength(5);
  for (const [key, x] of [['left', 800], ['left', 1960], ['clear', 720], ['right', 6360], ['bar', 6800], ['center', 2500], ['decimal', 4880]]) {
    expect(xml).toMatch(new RegExp(`<w:tab(?=[^>]*w:val="${key}")(?=[^>]*w:pos="${x}")`));
  }
  expect(xml).toContain('w:leader="dot"');

  const pdf = await downloadFrom(page, 'Flatten');
  const parsed = await getDocument({ data: Uint8Array.from(pdf.bytes) }).promise;
  try {
    const sheet = await parsed.getPage(1);
    const items = (await sheet.getTextContent()).items.filter(item => 'str' in item);
    const number = items.find(item => item.str === '1.2')!;
    const point = number.transform[4];
    const first = items.find(item => item.str === 'First')!;
    const second = items.find(item => item.str === 'Second')!;
    const right = items.find(item => item.str === 'Right edge updated')!;
    const centered = items.find(item => item.str === 'Centered')!;
    expect(first.transform[4] - point).toBeCloseTo(40, 0);
    expect(second.transform[4] - point).toBeCloseTo(98, 0);
    expect(right.transform[4] + right.width - point).toBeCloseTo(318, 0);
    expect(centered.transform[4] + centered.width / 2 - point).toBeCloseTo(125, 0);
    const operators = await sheet.getOperatorList();
    expect(operators.argsArray.some((args, index) => operators.fnArray[index] === OPS.setDash
      && (args?.[0]?.length ?? 0) > 0)).toBe(true);
    const decimal = items.find(item => item.str === '12.50')!;
    // 11 pt Helvetica-Bold tabular digits: two 556/1000-em characters.
    expect(decimal.transform[4] + 2 * 11 * .556 - point).toBeCloseTo(244, 0);
  } finally { await parsed.destroy(); }

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const project = await downloadFrom(page, 'Save Writer Project');
  await page.reload();
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByLabel('Import editable Writer project or PDF').setInputFiles({
    name: project.name, mimeType: 'application/zip', buffer: project.bytes,
  });
  await expect.poll(() => positions(preview)).toEqual(expected);
});
