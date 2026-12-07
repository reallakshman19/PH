import { openCanvasPdfTools } from './fixtures/enggTools';
import { expect, test } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { drawSourceRectangle, openPortRegion } from './fixtures/sourceRegionSelection';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('guided region opens two different engines without a separate save or advanced settings', async ({ page }) => {
  const doc = await PDFDocument.create();
  const schematic = doc.addPage([500, 400]);
  const plan = doc.addPage([500, 400]);
  const ink = rgb(0, 0, 0);
  for (const sheet of [schematic, plan]) {
    sheet.drawLine({ start: { x: 80, y: 285 }, end: { x: 260, y: 285 }, thickness: 1, color: ink });
  }
  plan.drawLine({ start: { x: 80, y: 297 }, end: { x: 260, y: 297 }, thickness: 1, color: ink });
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click()]);
  await chooser.setFiles({ name: 'guided-port-synthetic.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await openCanvasPdfTools(page);
  const regions = await openPortRegion(page, page.getByTestId('pdf-vector-port-panel'));
  const work = page.getByRole('region', { name: 'Engineering V3 workspace' });
  await expect(regions.getByRole('combobox', { name: 'Canvas output' })).toHaveCount(0);
  for (const row of [
    { name: 'Schematic sample', purpose: 'schematic', lines: 'centerline', label: 'P&ID / PEFS', engine: 'schematic-v3', representation: 'centerline' },
    { name: 'Plan sample', purpose: 'piping', lines: 'paired-outlines', label: 'Piping', engine: 'piping-v3', representation: 'pipe-od' },
  ]) {
    if (row.purpose === 'piping') {
      await regions.getByRole('button', { name: 'Next source page' }).click();
      await expect(regions.getByLabel('Read-only PDF source page 2')).toBeVisible();
    }
    await drawSourceRectangle(page, regions, [50, 70, 280, 145]);
    const setup = regions.getByRole('region', { name: 'Region setup' });
    await setup.getByRole('textbox', { name: 'Name', exact: true }).fill(row.name);
    await setup.getByRole('combobox', { name: 'Purpose', exact: true }).selectOption(row.purpose);
    if (row.purpose === 'piping') await setup.getByRole('combobox', { name: 'View', exact: true }).selectOption('plan');
    await setup.getByRole('combobox', { name: 'Lines represent', exact: true }).selectOption(row.lines);
    await expect(setup.getByText(/^Recognition:/)).toContainText(row.label);
    await expect(setup.getByRole('combobox', { name: 'Representation', exact: true })).toHaveCount(0);
    await setup.getByRole('button', { name: 'Save & open in Canvas V3', exact: true }).click();
    const engine = work.getByTestId('v3-engine-used');
    await expect(engine).toContainText(row.engine);
    await expect(engine).toHaveAttribute('data-representation', row.representation);
    await work.getByRole('button', { name: 'Back to Source Regions', exact: true }).click();
    await expect(regions.getByRole('list', { name: 'Saved source regions' }).getByRole('button', { name: row.name })).toBeVisible();
    await expect(regions.getByRole('button', { name: 'Port Selected Regions' })).toHaveCount(0);
  }
  await expect(page.getByRole('region', { name: 'Normal PDF' }).locator('[data-annotation-type]')).toHaveCount(0);
});
