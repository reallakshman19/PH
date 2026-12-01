import { expect, test, type Page } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import type { WriterElementV2, WriterTableCell } from '../src/core/writer-v2/types';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const canvas = (page: Page) => page.getByTestId('writer-blank-page-canvas');
const ids = Array.from({ length: 55 }, (_, n) => `TROW${String(n + 1).padStart(3, '0')}`);
const title = 'TABLE-HEADER-CONTROL';

async function setup(page: Page) {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
}
async function getExport(page: Page, name: string, tab = 'File') {
  await page.getByRole('tab', { name: tab, exact: true }).click();
  const [out] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return new Uint8Array(await readFile(await out.path()));
}
async function loadProject(page: Page, zip: Uint8Array) {
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByLabel('Import editable Writer project or PDF').setInputFiles({
    name: 'table-flow-fixture.pdfhub.zip', mimeType: 'application/zip', buffer: Buffer.from(zip),
  });
}
async function assertPdf(bytes: Uint8Array, list: string[]) {
  const pdf = await getDocument({ data: bytes.slice() }).promise;
  try {
    expect(pdf.numPages).toBe(3);
    const rows: string[] = [];
    let groupedPage = 0;
    for (let i = 1; i <= 3; i++) {
      const sheet = await pdf.getPage(i);
      const entries = (await sheet.getTextContent()).items.filter(item => 'str' in item);
      const raw = entries.map(item => item.str).join(' ');
      expect(raw.match(/TABLE-HEADER-CONTROL/g)).toHaveLength(1);
      expect(entries.every(item => item.transform[5] >= 35 && item.transform[5] <= 806)).toBe(true);
      if (raw.includes('TROW006') || raw.includes('TROW007')) {
        expect(raw).toContain('TROW006');
        expect(raw).toContain('TROW007');
        expect(raw).toContain('MERGED-CONTROL');
        groupedPage = i;
      }
      rows.push(...raw.match(/TROW\d{3}/g) ?? []);
    }
    expect(groupedPage).toBe(2);
    expect(rows).toEqual(list);
  } finally { await pdf.destroy(); }
}

test('Blank Writer table flows over three pages, exports one native Word table, and reopens for editing', async ({ page, browser }, info) => {
  test.setTimeout(65000);
  await setup(page);
  await button(page, 'Blank Doc').click();
  await button(page, 'Create Writer document').click();
  await button(page, 'Table').click();
  await canvas(page).first().click({ position: { x: 110, y: 130 } });
  await expect(page.locator('[data-writer-table-box-root]')).toHaveCount(1);
  const baseline = await JSZip.loadAsync(await getExport(page, 'Save Writer Project'));
  const elements = JSON.parse(await baseline.file('writer-elements.json')!.async('string')) as WriterElementV2[];
  const seed = elements[0];
  seed.rect = { x: 54, y: 498, width: 380, height: 163 };
  seed.tableData = {
    columns: [{ id: 'item', label: title, width: 220 }, { id: 'notes', label: 'Notes', width: 160 }],
    rows: ids.map((id, n) => ({
      id, height: 25,
      cells: [{ id: `key-${id}`, text: id }, { id: `note-${id}`,
        text: n === 5 ? 'MERGED-CONTROL\nSecond line' : n === 6 ? '' : `data ${n + 1}`,
        ...(n === 5 ? { rowSpan: 2 } : n === 6 ? { mergedInto: { rowIndex: 5, columnIndex: 1 } } : {}),
      }] as WriterTableCell[],
    })),
  };
  baseline.file('writer-elements.json', JSON.stringify(elements));
  await loadProject(page, await baseline.generateAsync({ type: 'uint8array' }));
  await expect(page.locator('[data-writer-table-box-root]').getByText('TROW055')).toBeAttached();
  await page.locator('[data-writer-v2-element-id]').first().click({ position: { x: 5, y: 5 } });
  await button(page, 'Auto-flow table').click();
  await expect(page.getByText('Auto-flow on', { exact: true })).toBeVisible();
  await expect(canvas(page)).toHaveCount(3);
  const pdf = await getExport(page, 'Export flattened PDF');
  await assertPdf(pdf, ids);
  const word = await getExport(page, 'DOCX', 'Write');
  const docx = await JSZip.loadAsync(word);
  const xml = await docx.file('word/document.xml')!.async('string');
  expect(xml.match(/<w:tbl>/g)).toHaveLength(1);
  expect(xml.match(/<w:tblHeader(?:[\s/])/g)).toHaveLength(1);
  expect(xml.match(/<w:cantSplit(?:[\s/])/g)).toHaveLength(56);
  expect(xml.match(/TROW\d{3}/g)).toEqual(ids);
  expect(xml.match(/TABLE-HEADER-CONTROL/g)).toHaveLength(1);
  expect(xml).toMatch(/<w:vMerge w:val="restart"\s*\/>/);
  expect(xml).toContain('<w:keepNext');
  expect(xml).toContain('<w:br');
  expect(xml).not.toMatch(/<w:br[^>]+w:type="page"/);
  await Promise.all([writeFile(info.outputPath('table-flow.pdf'), pdf), writeFile(info.outputPath('table-flow.docx'), word)]);
  const project = await getExport(page, 'Save Writer Project');
  const zip = await JSZip.loadAsync(project);
  expect(JSON.parse(await zip.file('writer-elements.json')!.async('string'))).toMatchObject([
    { type: 'tableBox', flowToPages: true, tableData: seed.tableData },
  ]);
  expect(JSON.parse(await zip.file('writer-document-meta.json')!.async('string')).pageCount).toBe(1);

  const context = await browser.newContext();
  try {
    const fresh = await context.newPage();
    await setup(fresh);
    await loadProject(fresh, project);
    await expect(canvas(fresh)).toHaveCount(3);
    await button(fresh, 'Edit Auto-flow table').last().click();
    const properties = fresh.locator('[data-writer-table-properties-dock]');
    await expect(properties).toBeVisible();
    const dock = properties.getByRole('combobox');
    await dock.first().selectOption({ label: '55' });
    await expect(dock.first()).toHaveValue('54');
    const text = properties.getByLabel('Selected table cell text');
    await expect(text).toHaveValue('TROW055');
    await text.fill('TROW055 UPDATED');
    await text.blur();
    await expect(fresh.getByText('Auto-flow on', { exact: true })).toBeVisible();
    const updated = await getExport(fresh, 'Export flattened PDF');
    await assertPdf(updated, ids);
    const reopenedOutput = await getDocument({ data: updated.slice() }).promise;
    try {
      const sheet = await reopenedOutput.getPage(3);
      const content = (await sheet.getTextContent()).items.filter(item => 'str' in item).map(item => item.str).join(' ');
      expect(content).toMatch(/TROW055\s+UPDATED/);
    } finally { await reopenedOutput.destroy(); }
  } finally { await context.close(); }
});
