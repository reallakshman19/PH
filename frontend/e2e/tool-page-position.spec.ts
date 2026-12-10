import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { captureStructuralViewport } from './fixtures/structuralViewport';

test.use({ viewport: { width: 1440, height: 900 } });

const statusPage = (page: Page) => page.locator('input[aria-label^="Page "][inputmode="numeric"]');

async function expectPage(page: Page, number: number) {
  await expect(page.locator(`[data-page="${number}"] canvas`).first()).toBeInViewport({ ratio: 0.25, timeout: 12_000 });
  await expect(statusPage(page)).toHaveValue(String(number));
}

async function goToPage(page: Page, number: number) {
  await statusPage(page).fill(String(number));
  await statusPage(page).press('Enter');
  await expectPage(page, number);
}

async function openFixture(page: Page) {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= 13; number++) {
    const height = number % 3 === 0 ? 1120 : 880;
    const sheet = pdf.addPage([660, height]);
    sheet.drawText(`Page-position fixture ${number}`, { x: 60, y: height - 95, size: 22, font });
    if (number === 1 || number === 12) {
      sheet.drawText('RetentionNeedle', { x: 95, y: height - 205, size: 20, font });
    }
  }
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({
    name: 'tool-page-position.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await pdf.save()),
  });
  await expectPage(page, 1);
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(60_000);
  await openFixture(page);
});

test('keeps the visible page when switching tools and rebuilding the view', async ({ page }) => {
  await goToPage(page, 8);
  for (const name of ['Annotate', 'Draw', 'Write', 'Organize', 'Automate', 'File', 'View']) {
    await test.step(name, async () => {
      await page.getByRole('tab', { name, exact: true }).click();
      await expectPage(page, 8);
    });
  }

  for (const name of ['Single', 'Continuous', 'Two-Page', 'Continuous']) {
    await test.step(name, async () => {
      await page.getByRole('button', { name, exact: true }).click();
      await expectPage(page, 8);
    });
  }

  const pageEight = page.locator('[data-page="8"]');
  for (const [mode, tool, annotation] of [
    ['Annotate', 'Comment', 'comment'],
    ['Draw', 'Rectangle', 'shape-rect'],
  ]) {
    await test.step(`Place ${tool} on page 8`, async () => {
      await page.getByRole('tab', { name: mode, exact: true }).click();
      await page.getByRole('button', { name: tool, exact: true }).click();
      await pageEight.getByTestId('annotation-creation-hit-target').click({ position: { x: 200, y: tool === 'Comment' ? 220 : 410 } });
      await expect(pageEight.locator(`[data-annotation-type="${annotation}"]`)).toBeVisible();
      await expectPage(page, 8);
    });
  }

  const scroller = await page.locator('[data-vlist-wrapper]').boundingBox();
  if (!scroller) throw new Error('PDF viewport is unavailable');
  await page.mouse.move(scroller.x + scroller.width / 2, scroller.y + 160);
  await page.mouse.wheel(0, 980);
  await expectPage(page, 9);
});

test('keeps page identity through rotate, history, export and deletion', async ({ page }) => {
  await page.getByRole('tab', { name: 'Organize' }).click();
  await goToPage(page, 8);
  const continuity=await captureStructuralViewport(page);

  await test.step('Rotate page 8', async () => {
    await page.getByRole('button', { name: 'Rotate selected or current pages' }).click();
    await expect(page.getByText('Rotated 1 page(s) by 90°.')).toBeVisible();
    await expectPage(page, 8);
    await continuity.assertRetained();
  });

  await goToPage(page, 10);
  const redo = page.getByTitle('Redo', { exact: true });
  await test.step('Undo a rotation while reading page 10', async () => {
    await page.getByTitle('Undo', { exact: true }).click();
    await expect(redo).toBeEnabled();
    await expectPage(page, 10);
    await continuity.assertRetained();
  });
  await test.step('Redo the rotation while reading page 10', async () => {
    await redo.click();
    await expect(redo).toBeDisabled();
    await expectPage(page, 10);
    await continuity.assertRetained();
  });

  await test.step('Bates numbering preserves the position within page 10', async () => {
    const viewport = page.locator('[data-vlist-wrapper]');
    const position = await viewport.boundingBox();
    if (!position) throw new Error('PDF viewport is unavailable');
    const pageTop = () => viewport.locator('[data-page="10"]').evaluate((node) => (
      node.getBoundingClientRect().top - node.closest('[data-vlist-wrapper]')!.getBoundingClientRect().top
    ));
    const startingTop = await pageTop();
    await page.mouse.move(position.x + position.width / 2, position.y + 160);
    await page.mouse.wheel(0, 180);
    await expect.poll(pageTop).toBeLessThan(startingTop - 100);
    const scrolledTop = await pageTop();

    await page.getByTestId('toolbar-organize-more-btn').click();
    await page.getByTestId('organize-menu-bates').click();
    await page.getByRole('button', { name: /Apply Stamp to/i }).click();
    await expect(page.getByText(/Bates Numbering Complete/i)).toBeVisible();
    await expectPage(page, 10);
    await expect.poll(async () => Math.abs(await pageTop() - scrolledTop)).toBeLessThan(12);
  });

  await page.getByRole('tab', { name: 'File' }).click();
  for (const name of ['Save', 'Export flattened PDF']) {
    await test.step(name, async () => {
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name, exact: true }).click(),
      ]);
      expect(await download.failure()).toBeNull();
      await expectPage(page, 10);
      if (name === 'Save') {
        const { PDFDocument } = await import('pdf-lib');
        const saved = await PDFDocument.load(await readFile(await download.path()));
        expect(saved.getPage(7).getRotation().angle).toBe(90);
        expect(saved.getPage(0).getRotation().angle).toBe(0);
      }
    });
  }
  await test.step('Export PDF/A', async () => {
    await page.getByRole('button', { name: 'Export PDF/A', exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 25_000 }),
      page.getByTestId('pdfa-export-submit').click(),
    ]);
    expect(await download.failure()).toBeNull();
    await expect(page.getByTestId('pdfa-export-dialog')).toBeHidden();
    await expectPage(page, 10);
  });

  await page.getByRole('tab', { name: 'Organize' }).click();
  await goToPage(page, 13);
  await test.step('Delete the last page and retain the nearest surviving page', async () => {
    await page.getByRole('button', { name: 'Delete selected or current pages' }).click();
    await page.getByRole('dialog', { name: 'Delete page?' }).getByRole('button', { name: 'Delete page', exact: true }).click();
    await expect(statusPage(page)).toHaveAttribute('aria-label', 'Page 12 of 12');
    await expectPage(page, 12);
    await continuity.assertRetained();
  });
  await continuity.dispose();
});

test('search navigates on request and stays out of edits and ordinary page navigation', async ({ page }) => {
  await page.keyboard.press('Control+f');
  const search = page.getByPlaceholder('Find in document');
  await expect(search).toBeFocused();
  await search.fill('RetentionNeedle');
  await search.press('Enter');
  await expect(page.getByTestId('topnav-search-match-badge')).toHaveText(/^[12]\/2$/);
  await expectPage(page, 1);

  await goToPage(page, 8);
  await page.getByRole('tab', { name: 'Organize' }).click();
  await page.getByRole('button', { name: 'Rotate selected or current pages' }).click();
  await expect(page.getByText('Rotated 1 page(s) by 90°.')).toBeVisible();
  await expectPage(page, 8);

  await expect(page.getByTestId('topnav-search-match-badge')).toHaveText(/^[12]\/2$/);
  await page.getByRole('button', { name: 'Next match', exact: true }).click();
  await expectPage(page, 12);
});

test('collation keeps the original page visible at its new page number', async ({ page }) => {
  await page.getByRole('tab', { name: 'Organize' }).click();
  await goToPage(page, 8);

  const { PDFDocument } = await import('pdf-lib');
  const donor = await PDFDocument.create();
  donor.addPage([595, 842]).drawText('Donor page A');
  donor.addPage([595, 842]).drawText('Donor page B');
  await page.getByTestId('toolbar-organize-more-btn').click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByTestId('organize-menu-collate').click(),
  ]);
  await chooser.setFiles({ name: 'collation-donor.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await donor.save()) });
  const continuity=await captureStructuralViewport(page);
  await page.getByTestId('collate-submit-button').click();

  await expect(page.getByText('Collation Complete', { exact: true })).toBeVisible();
  await expect(statusPage(page)).toHaveAttribute('aria-label', 'Page 10 of 15');
  await expectPage(page, 10);
  await continuity.assertRetained();
  await continuity.dispose();
});
