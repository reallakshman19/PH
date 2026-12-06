import { openEnggTools } from './fixtures/enggTools';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import JSZip from 'jszip';

test('V3 standalone CAD records appearance in its own undo history and drawing ZIP', async ({ page }) => {
  const line = (n: number, y: number, strokeColor: string, strokeWidth: number) => ({
    pathId: 'cad-local-path-1-' + String(n).repeat(32),
    pathSha256: 'sha256:' + String(n).repeat(64),
    pageNumber: 1, nativeOrder: n, x: 0, y: 0, hidden: false,
    native: { strokeColor, strokeWidth, paintingOp: 'stroke', subpaths: [{ operations: [
      { type: 'move', point: { x: 50, y } }, { type: 'line', point: { x: 170, y } },
    ] }] },
  });
  const source = line(1, 70, '#a30000', 4);
  const target = line(2, 130, '#244ac2', 1);
  const fixture = { format: 'pdfhub-cad', version: 1, sheet: { id: 'appearance-two-lines', title: 'Two lines', width: 400, height: 300,
    grid: false, snap: false, calibration: { unit: 'mm', scaleRatio: 1, precision: 2 } }, entities: [source, target] };
  await page.goto('/');
  const tools = await openEnggTools(page);
  for (const name of ['Convert to Canvas', 'Read MTO', 'Region based OCR']) {
    await expect(tools.getByRole('button', { name, exact: true })).toBeDisabled();
  }
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), tools.getByRole('button', { name: 'Open CAD drawing', exact: true }).click()]);
  await chooser.setFiles({
    name: 'appearance.pdfhub.cad.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
  });
  const drawing = page.getByRole('region', { name: 'Standalone Engineering V3' });
  const path = drawing.getByLabel('Edited CAD paths');
  await path.selectOption(source.pathId);
  await drawing.getByRole('button', { name: 'Copy appearance', exact: true }).click();
  await path.selectOption(target.pathId);
  await drawing.getByRole('button', { name: 'Paste appearance', exact: true }).click();
  await expect(drawing.getByText('Appearance applied to 1 path(s).', { exact: true })).toBeVisible();

  const readEdits = async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'), drawing.getByRole('button', { name: 'Save CAD drawing', exact: true }).click(),
    ]);
    const archive = await JSZip.loadAsync(await readFile(await download.path()));
    const project = JSON.parse(await archive.file('engineering-v3/project.json')!.async('text'));
    return project.regions[0].document.cadEdits;
  };
  const after = await readEdits();
  expect(after[source.pathId].native).toMatchObject({ strokeColor: '#a30000', strokeWidth: 4 });
  expect(after[target.pathId].native).toMatchObject({ strokeColor: '#a30000', strokeWidth: 4, subpaths: target.native.subpaths });
  await drawing.getByRole('button', { name: 'Undo preview edit', exact: true }).click();
  expect((await readEdits())[target.pathId].native).toMatchObject({ strokeColor: '#244ac2', strokeWidth: 1 });
  await drawing.getByRole('button', { name: 'Redo preview edit', exact: true }).click();
  expect((await readEdits())[target.pathId].native).toMatchObject({ strokeColor: '#a30000', strokeWidth: 4 });
});
