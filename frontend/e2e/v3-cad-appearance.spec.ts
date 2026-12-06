import { openEnggTools } from './fixtures/enggTools';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import JSZip from 'jszip';

for (const width of [1440, 390]) test(`V3 CAD tools preserve appearance edits and keyboard access at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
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
  const groups = drawing.getByRole('group', { name: 'Selected path tools' });
  const position = groups.getByRole('button', { name: 'Position', exact: true });
  const geometry = groups.getByRole('button', { name: 'Geometry', exact: true });
  const appearance = groups.getByRole('button', { name: 'Appearance', exact: true });
  const move = drawing.getByRole('button', { name: 'Move path', exact: true });
  const copy = drawing.getByRole('button', { name: 'Copy appearance', exact: true });
  const rotate = drawing.getByRole('button', { name: 'Rotate', exact: true });
  await expect(position).toHaveAttribute('aria-pressed', 'true');
  await expect(move).toBeVisible();
  await expect(copy).toBeHidden();
  await expect(rotate).toBeHidden();
  await expect(groups.getByRole('button', { name: 'Content', exact: true })).toHaveCount(0);
  await move.click();
  await expect(move).toHaveAttribute('aria-pressed', 'true');
  await geometry.focus();
  await page.keyboard.press('Enter');
  await expect(rotate).toBeVisible();
  await expect(move).toBeHidden();
  await appearance.focus();
  await page.keyboard.press('Space');
  await expect(appearance).toHaveAttribute('aria-pressed', 'true');
  await expect(rotate).toBeHidden();
  await expect(copy).toBeVisible();
  await expect.poll(() => groups.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await copy.click();
  await position.click();
  await expect(move).toHaveAttribute('aria-pressed', 'false');
  await appearance.click();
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
