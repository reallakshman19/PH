import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import JSZip from 'jszip';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const EXPECTED_GRAVITATION_SHA256 =
  '39D4B0E7996B2B4AC428078901BD8C4736E6BDCFD872E2F650196273DF07BE95';

const PRIVATE_PDF_PATH = process.env.WP01_PRIVATE_PDF_PATH;
const PRIVATE_OUTPUT_DIR = process.env.WP01_PRIVATE_TEST_OUTPUT_DIR;

type OwnerPreset = 'balanced' | 'ten-page-batch';

interface ObservedBatchTask {
  id: string;
  status: string;
  pagesText: string;
  errorText: string | null;
}

interface ObservedAssetRequest {
  urlPath: string;
  status: number | null;
  failed: boolean;
  failureText: string | null;
}

interface LiveProgressSnapshot {
  elapsedMs: number;
  jobRowText: string | null;
  batchStatus: string | null;
  activeBatchPages: string | null;
  diagnosticsTail: string[];
}

interface OwnerRunOutcome {
  label: string;
  phase: 'cold-startup' | 'warmup' | 'measured';
  preset: OwnerPreset;
  cacheState: 'cold' | 'warm';
  browserName: string;
  browserVersion: string;
  engineId: string;
  enginePackageVersion: string;
  pdfjsPackageVersion: string;
  pipelineMode: string;
  ocrSettings: {
    preset: string;
    preprocessing: string;
    domainLexicon: string;
    rasterScale: string;
    maxPagesPerJob: string | null;
    maxCanvasPixels: string;
    timeoutMs: string;
    timeoutPerAdditionalPageMs?: string;
    multiPass: boolean;
    preserveInterwordSpaces: boolean;
    allowLargeJobs: boolean | null;
  };
  cacheInspectionBeforeRun: {
    indexedDbNames: string[];
    cacheStorageKeys: string[];
  };
  cacheInspectionAfterRun: {
    indexedDbNames: string[];
    cacheStorageKeys: string[];
  };
  startedAtIso: string;
  finishedAtIso: string;
  timeToFirstResultMs: number | null;
  timeTo25PagesMs: number | null;
  elapsedMs: number;
  terminalState: 'completed' | 'error' | 'spec-timeout';
  errorMessage: string | null;
  runStatusText: string | null;
  lastProgressSnapshot: LiveProgressSnapshot | null;
  batchQueueStatus: string | null;
  batchTasks: ObservedBatchTask[];
  executionDiagnostics: string[];
  uiSummaryPages: number | null;
  uiSummaryWords: number | null;
  peakLiveRasterPages: number | null;
  peakLiveRasterBytes: number | null;
  downloadButtonLabel: string | null;
  coverageCounts: {
    requested: number;
    completed: number;
    blank: number;
    failed: number;
    timedOut: number;
    cancelled: number;
    pending: number;
    incomplete: number;
    usable: number;
  } | null;
  uniquePageCount: number;
  pageNumbersObserved: number[];
  markdownSavedPath: string | null;
  jsonSavedPath: string | null;
  projectResultSavedPath: string | null;
  workerErrors: string[];
  pageErrors: string[];
  assetRequests: ObservedAssetRequest[];
}

test.use({ viewport: { width: 1440, height: 900 }, trace: 'off' });

async function readPackageVersions(): Promise<{ tesseract: string; pdfjs: string }> {
  const pkgPath = path.join(process.cwd(), 'package.json');
  const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  return {
    tesseract: pkg.dependencies?.['tesseract.js'] ?? 'unknown',
    pdfjs: pkg.dependencies?.['pdfjs-dist'] ?? 'unknown',
  };
}

async function readVerifiedSourcePdf(): Promise<{
  bytes: Buffer;
  sha256: string;
  fileName: string;
}> {
  if (!PRIVATE_PDF_PATH) {
    throw new Error('WP01_PRIVATE_PDF_PATH is required');
  }
  if (!PRIVATE_OUTPUT_DIR) {
    throw new Error('WP01_PRIVATE_TEST_OUTPUT_DIR is required');
  }
  const bytes = await fs.readFile(PRIVATE_PDF_PATH);
  const sha256 = createHash('sha256').update(bytes).digest('hex').toUpperCase();
  const expected = (process.env.OCR_OWNER_EXPECTED_SHA256 ?? EXPECTED_GRAVITATION_SHA256).toUpperCase();
  expect(sha256, 'Owner PDF SHA-256 mismatch').toBe(expected);
  return {
    bytes,
    sha256,
    fileName: path.basename(PRIVATE_PDF_PATH),
  };
}

async function inspectBrowserCaches(page: Page): Promise<{
  indexedDbNames: string[];
  cacheStorageKeys: string[];
}> {
  return page.evaluate(async () => {
    const idbFactory = indexedDB as unknown as {
      databases?: () => Promise<Array<{ name?: string }>>;
    };
    const indexedDbNames = typeof idbFactory.databases === 'function'
      ? (await idbFactory.databases()).map((db) => db.name ?? '').filter(Boolean)
      : [];
    const cacheStorageKeys = typeof caches !== 'undefined' ? await caches.keys() : [];
    return { indexedDbNames, cacheStorageKeys };
  });
}

async function downloadExportText(
  page: Page,
  tabTestId: 'ocr-export-tab-markdown' | 'ocr-export-tab-json',
): Promise<string | null> {
  const panel = page.getByTestId('ocr-structured-export-panel');
  if ((await panel.count()) === 0) return null;

  await page.getByTestId(tabTestId).click();
  const downloadBtn = page.getByTestId('ocr-export-download-btn');
  if (!(await downloadBtn.isEnabled())) return null;

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30_000 }),
    downloadBtn.click(),
  ]);
  const stream = await download.createReadStream();
  if (!stream) {
    await download.delete();
    return null;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  await download.delete();
  return Buffer.concat(chunks).toString('utf8');
}

async function tryReadProjectOcrResult(page: Page): Promise<{
  manifest: Record<string, unknown> | null;
  result: {
    documentFingerprint?: string;
    engineId?: string;
    profileId?: string;
    pages?: Array<{
      pageIndex?: number;
      pageNumber?: number;
      status?: string;
      words?: unknown[];
      blocks?: unknown[];
      diagnostics?: unknown[];
    }>;
    diagnostics?: unknown[];
  } | null;
}> {
  try {
    await page.getByRole('tab', { name: 'Write' }).click();
    const saveBtn = page.getByRole('button', { name: 'Save Project' });
    if ((await saveBtn.count()) === 0 || !(await saveBtn.isEnabled())) {
      return { manifest: null, result: null };
    }
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 45_000 }),
      saveBtn.click({ timeout: 10_000 }),
    ]);
    const stream = await download.createReadStream();
    if (!stream) {
      await download.delete();
      return { manifest: null, result: null };
    }
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    await download.delete();
    const zip = await JSZip.loadAsync(Buffer.concat(chunks));
    const manifestEntry = zip.file('ocr/manifest.json');
    const resultEntry = zip.file('ocr/result.json');
    const manifest = manifestEntry
      ? (JSON.parse(await manifestEntry.async('text')) as Record<string, unknown>)
      : null;
    const result = resultEntry
      ? (JSON.parse(await resultEntry.async('text')) as {
          documentFingerprint?: string;
          engineId?: string;
          profileId?: string;
          pages?: Array<{
            pageIndex?: number;
            pageNumber?: number;
            status?: string;
            words?: unknown[];
            blocks?: unknown[];
            diagnostics?: unknown[];
          }>;
          diagnostics?: unknown[];
        })
      : null;
    return { manifest, result };
  } catch {
    return { manifest: null, result: null };
  }
}

async function runSingleOwnerOcrTrial(input: {
  context: BrowserContext;
  browserName: string;
  browserVersion: string;
  pkgVersions: { tesseract: string; pdfjs: string };
  source: { bytes: Buffer; sha256: string; fileName: string };
  preset: OwnerPreset;
  fixedTimeout?: boolean;
  phase: 'cold-startup' | 'warmup' | 'measured';
  cacheState: 'cold' | 'warm';
  label: string;
  outDir: string;
  maxWaitMs: number;
}): Promise<OwnerRunOutcome> {
  const page = await input.context.newPage();
  const workerErrors: string[] = [];
  const pageErrors: string[] = [];
  const assetRequests: ObservedAssetRequest[] = [];

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      workerErrors.push(msg.text());
    }
  });
  page.on('requestfinished', async (req) => {
    const url = req.url();
    if (!/(tesseract|traineddata|wasm|pdf\.worker|ocrWorker|ocrRasterWorker)/i.test(url)) {
      return;
    }
    try {
      const resp = await req.response();
      const parsed = new URL(url);
      assetRequests.push({
        urlPath: `${parsed.origin}${parsed.pathname}`,
        status: resp?.status() ?? null,
        failed: resp ? resp.status() >= 400 : false,
        failureText: null,
      });
    } catch {
      // Ignore closed-page races.
    }
  });
  page.on('requestfailed', (req) => {
    const url = req.url();
    if (!/(tesseract|traineddata|wasm|pdf\.worker|ocrWorker|ocrRasterWorker)/i.test(url)) {
      return;
    }
    assetRequests.push({
      urlPath: url,
      status: null,
      failed: true,
      failureText: req.failure()?.errorText ?? 'requestfailed',
    });
  });

  try {
    await stubNativeFilePickers(page);
    await page.goto('./');
    const cacheInspectionBeforeRun = await inspectBrowserCaches(page);

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 20_000 }),
      page.getByRole('button', { name: 'Browse Files' }).click(),
    ]);
    await chooser.setFiles({
      name: input.source.fileName,
      mimeType: 'application/pdf',
      buffer: input.source.bytes,
    });
    await expect(page.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 60_000 });

    await page.getByRole('button', { name: 'OCR', exact: true }).click();
    await expect(page.getByRole('radio', { name: /all/i })).toBeChecked();

    const advanced = page.getByTestId('ocr-run-advanced-settings');
    if ((await advanced.getAttribute('open')) === null) {
      await advanced.locator('summary').click();
    }
    await page.getByTestId('ocr-engine-select').selectOption('tesseract-js');
    await page.getByTestId('ocr-execution-preset').selectOption(input.preset);
    if (input.fixedTimeout) {
      await page.getByTestId('ocr-execution-timeout-per-page').fill('0');
    }

    const maxPagesEl = page.getByTestId('ocr-execution-max-pages');
    const allowLargeEl = page.getByTestId('ocr-execution-allow-large');
    const firstPageTimeout = await page.getByTestId('ocr-execution-timeout').inputValue();
    const additionalTimeoutEl = page.getByTestId('ocr-execution-timeout-per-page');
    const additionalTimeout = await additionalTimeoutEl.count() ? await additionalTimeoutEl.inputValue() : undefined;
    const ocrSettings = {
      preset: await page.getByTestId('ocr-execution-preset').inputValue(),
      preprocessing: await page.getByTestId('ocr-execution-preprocessing').inputValue(),
      domainLexicon: await page.getByTestId('ocr-execution-domain-lexicon').inputValue(),
      rasterScale: await page.getByTestId('ocr-execution-scale').inputValue(),
      maxPagesPerJob: (await maxPagesEl.count()) > 0 ? await maxPagesEl.inputValue() : null,
      maxCanvasPixels: await page.getByTestId('ocr-execution-max-pixels').inputValue(),
      timeoutMs: additionalTimeout === undefined ? firstPageTimeout : String(Number(firstPageTimeout) * 1000),
      ...(additionalTimeout === undefined ? {} : { timeoutPerAdditionalPageMs: String(Number(additionalTimeout) * 1000) }),
      multiPass: await page.getByTestId('ocr-execution-multi-pass').isChecked(),
      preserveInterwordSpaces: await page.getByTestId('ocr-execution-preserve-spaces').isChecked(),
      allowLargeJobs: (await allowLargeEl.count()) > 0 ? await allowLargeEl.isChecked() : null,
    };
    const pipelineMode = await page.getByTestId('ocr-pipeline-mode-select').inputValue();

    const runBtn = page.getByTestId('run-ocr-button');
    await expect(runBtn).toBeEnabled();

    const startedAtIso = new Date().toISOString();
    const startMs = performance.now();
    await runBtn.click();

    let timeToFirstResultMs: number | null = null;
    let timeTo25PagesMs: number | null = null;
    let lastProgressSnapshot: LiveProgressSnapshot | null = null;
    let running = true;

    const progressSampler = (async () => {
      while (running) {
        try {
          const snap = await page.evaluate((started) => {
            const jobRow = document.querySelector('[data-testid="ocr-job-row"]');
            const summary = document.querySelector('[data-testid="ocr-result-summary"]');
            const coverageBadge = document.querySelector('[data-testid="ocr-export-coverage-count"]');
            const runStatusEl = document.querySelector('[data-testid="ocr-run-status"]');
            const batchStatus = document.querySelector('[data-testid="ocr-batch-status"]');
            const runningRow = Array.from(document.querySelectorAll('[data-testid="ocr-batch-task-row"]'))
              .find((row) => row.querySelector('[data-testid="ocr-batch-task-status"]')?.textContent?.trim() === 'running');
            const diagRows = Array.from(
              document.querySelectorAll('[data-testid="ocr-diagnostics-message-list"] > div'),
            ).map((el) => el.textContent?.trim() ?? '');
            const covMatch = coverageBadge?.textContent?.match(/(\d+)\s*\/\s*(\d+)/);
            const runMatch = runStatusEl?.textContent?.match(/Recognizing\s+(\d+)\s*\/\s*(\d+)/i);
            const jobMatch = jobRow?.textContent?.match(/(\d+)\s*\/\s*(\d+)\s+pages processed/i);
            const completedPagesCount = Math.max(
              covMatch ? Number(covMatch[1]) : 0,
              runMatch ? Number(runMatch[1]) : 0,
              jobMatch ? Number(jobMatch[1]) : 0,
            );
            const hasFirstPage = Boolean(
              completedPagesCount >= 1
              || (summary?.textContent && /Pages\s*[1-9]\d*/i.test(summary.textContent)),
            );
            return {
              hasFirstPage,
              completedPagesCount,
              snapshot: {
                elapsedMs: Math.round(performance.now() - started),
                jobRowText: jobRow?.textContent?.trim() ?? null,
                batchStatus: batchStatus?.textContent?.trim() ?? null,
                activeBatchPages: runningRow?.querySelectorAll('div')[1]?.textContent?.trim() ?? null,
                diagnosticsTail: diagRows.slice(-4),
              },
            };
          }, 0);
          const nowElapsed = Math.round(performance.now() - startMs);
          lastProgressSnapshot = {
            ...snap.snapshot,
            elapsedMs: nowElapsed,
          };
          if (snap.hasFirstPage && timeToFirstResultMs === null) {
            timeToFirstResultMs = nowElapsed;
          }
          if (snap.completedPagesCount >= 25 && timeTo25PagesMs === null) {
            timeTo25PagesMs = nowElapsed;
          }
        } catch {
          break;
        }
        await page.waitForTimeout(500);
      }
    })();

    const terminalOutcome = await Promise.race([
      page
        .getByTestId('ocr-run-status')
        .filter({ hasText: 'OCR complete.' })
        .waitFor({ state: 'visible', timeout: input.maxWaitMs })
        .then(() => 'completed' as const),
      page
        .getByTestId('ocr-run-error')
        .waitFor({ state: 'visible', timeout: input.maxWaitMs })
        .then(() => 'error' as const),
    ]).catch(() => 'spec-timeout' as const);

    running = false;
    await progressSampler;
    const elapsedMs = Math.round(performance.now() - startMs);
    const finishedAtIso = new Date().toISOString();

    const cacheInspectionAfterRun = await inspectBrowserCaches(page);

    const errorMessage = (await page.getByTestId('ocr-run-error').count()) > 0
      ? ((await page.getByTestId('ocr-run-error').textContent()) ?? '').trim()
      : null;
    const runStatusText = (await page.getByTestId('ocr-run-status').count()) > 0
      ? ((await page.getByTestId('ocr-run-status').textContent()) ?? '').trim()
      : null;
    const batchQueueStatus = (await page.getByTestId('ocr-batch-status').count()) > 0
      ? ((await page.getByTestId('ocr-batch-status').textContent()) ?? '').trim()
      : null;

    const batchTasks: ObservedBatchTask[] = await page
      .getByTestId('ocr-batch-task-row')
      .evaluateAll((rows) =>
        rows.map((row) => {
          const spans = row.querySelectorAll('span');
          const id = spans[0]?.textContent?.trim() ?? '';
          const status =
            row.querySelector('[data-testid="ocr-batch-task-status"]')?.textContent?.trim() ?? '';
          const divs = row.querySelectorAll('div');
          const pagesText = divs[1]?.textContent?.trim() ?? '';
          const errorText = divs[2]?.textContent?.trim() ?? null;
          return { id, status, pagesText, errorText };
        }),
      );

    const executionDiagnostics = (await page.getByTestId('ocr-run-execution-diagnostics').count()) > 0
      ? await page.getByTestId('ocr-run-execution-diagnostics').locator('div.text-xs').allTextContents()
      : [];

    let uiSummaryPages: number | null = null;
    let uiSummaryWords: number | null = null;
    if ((await page.getByTestId('ocr-result-summary').count()) > 0) {
      const summaryText = (await page.getByTestId('ocr-result-summary').textContent()) ?? '';
      const pagesMatch = summaryText.match(/Pages\s*(\d+)/i);
      const wordsMatch = summaryText.match(/Words\s*(\d+)/i);
      uiSummaryPages = pagesMatch ? Number(pagesMatch[1]) : null;
      uiSummaryWords = wordsMatch ? Number(wordsMatch[1]) : null;
    }

    const panelAttr = await page.getByTestId('ocr-panel').evaluate((el) => ({
      pages: el.getAttribute('data-peak-live-raster-pages'),
      bytes: el.getAttribute('data-peak-live-raster-bytes'),
    }));
    const peakLiveRasterPages = panelAttr.pages !== null ? Number(panelAttr.pages) : null;
    const peakLiveRasterBytes = panelAttr.bytes !== null ? Number(panelAttr.bytes) : null;
    const downloadBtnLocator = page.getByTestId('ocr-export-download-btn');
    const downloadButtonLabel = (await downloadBtnLocator.count()) > 0
      ? ((await downloadBtnLocator.textContent()) ?? '').trim()
      : null;

    const mdText = await downloadExportText(page, 'ocr-export-tab-markdown');
    let markdownSavedPath: string | null = null;
    if (mdText !== null) {
      markdownSavedPath = path.join(input.outDir, `${input.label}.md`);
      await fs.writeFile(markdownSavedPath, mdText, 'utf8');
    }

    const jsonText = await downloadExportText(page, 'ocr-export-tab-json');
    let jsonSavedPath: string | null = null;
    let uniquePageNumbers: number[] = [];
    let coverageCounts: OwnerRunOutcome['coverageCounts'] = null;
    if (jsonText !== null) {
      jsonSavedPath = path.join(input.outDir, `${input.label}.ast.json`);
      await fs.writeFile(jsonSavedPath, jsonText, 'utf8');
      const parsedAst = JSON.parse(jsonText) as {
        pages?: Array<{ pageIndex?: number; pageNumber?: number }>;
        coverage?: { counts?: OwnerRunOutcome['coverageCounts'] };
      };
      coverageCounts = parsedAst.coverage?.counts ?? null;
      uniquePageNumbers = Array.from(
        new Set((parsedAst.pages ?? []).map((p) => (p.pageIndex ?? (p.pageNumber ?? 1) - 1) + 1)),
      ).sort((a, b) => a - b);
    }

    const projectOcr = await tryReadProjectOcrResult(page);
    let projectResultSavedPath: string | null = null;
    if (projectOcr.result) {
      projectResultSavedPath = path.join(input.outDir, `${input.label}.project-ocr-result.json`);
      await fs.writeFile(
        projectResultSavedPath,
        JSON.stringify({ manifest: projectOcr.manifest, result: projectOcr.result }, null, 2),
        'utf8',
      );
      if (uniquePageNumbers.length === 0 && Array.isArray(projectOcr.result.pages)) {
        uniquePageNumbers = Array.from(
          new Set(
            projectOcr.result.pages.map((p) => (p.pageIndex ?? (p.pageNumber ?? 1) - 1) + 1),
          ),
        ).sort((a, b) => a - b);
      }
    }

    const outcome: OwnerRunOutcome = {
      label: input.label,
      phase: input.phase,
      preset: input.preset,
      cacheState: input.cacheState,
      browserName: input.browserName,
      browserVersion: input.browserVersion,
      engineId: 'tesseract-js',
      enginePackageVersion: input.pkgVersions.tesseract,
      pdfjsPackageVersion: input.pkgVersions.pdfjs,
      pipelineMode,
      ocrSettings,
      cacheInspectionBeforeRun,
      cacheInspectionAfterRun,
      startedAtIso,
      finishedAtIso,
      timeToFirstResultMs,
      timeTo25PagesMs,
      elapsedMs,
      terminalState: terminalOutcome,
      errorMessage,
      runStatusText,
      lastProgressSnapshot,
      batchQueueStatus,
      batchTasks,
      executionDiagnostics,
      uiSummaryPages,
      uiSummaryWords,
      peakLiveRasterPages,
      peakLiveRasterBytes,
      downloadButtonLabel,
      coverageCounts,
      uniquePageCount: uniquePageNumbers.length,
      pageNumbersObserved: uniquePageNumbers,
      markdownSavedPath,
      jsonSavedPath,
      projectResultSavedPath,
      workerErrors,
      pageErrors,
      assetRequests,
    };

    await fs.writeFile(
      path.join(input.outDir, `${input.label}.outcome.json`),
      JSON.stringify(outcome, null, 2),
      'utf8',
    );
    return outcome;
  } finally {
    await page.close();
  }
}

function summarizeMetric(values: number[]): {
  count: number;
  medianMs: number | null;
  minMs: number | null;
  maxMs: number | null;
} {
  if (values.length === 0) {
    return { count: 0, medianMs: null, minMs: null, maxMs: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianMs = sorted.length % 2 === 1
    ? sorted[mid]!
    : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
  return {
    count: sorted.length,
    medianMs,
    minMs: sorted[0]!,
    maxMs: sorted[sorted.length - 1]!,
  };
}

test('Phase 0 baseline: compiled-browser Balanced (cutoff) and 10-Page Batch Mode benchmark', async ({
  browser,
  browserName,
}) => {
  test.skip(
    !PRIVATE_PDF_PATH
      || (process.env.OCR_OWNER_SUITE !== 'phase0' && process.env.OCR_OWNER_SUITE !== 'all'),
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=phase0 to execute the Phase 0 baseline owner benchmark.',
  );
  test.setTimeout(90 * 60_000);

  const source = await readVerifiedSourcePdf();
  const pkgVersions = await readPackageVersions();
  const outDir = path.join(PRIVATE_OUTPUT_DIR!, 'phase0-baseline');
  await fs.mkdir(outDir, { recursive: true });

  const requestedCondition = (process.env.OCR_OWNER_PRESET ?? 'both') as
    | 'balanced'
    | 'ten-page-batch'
    | 'both';
  const warmupCount = Number(process.env.OCR_OWNER_WARMUP_RUNS ?? '1');
  const measuredCount = Number(process.env.OCR_OWNER_MEASURED_RUNS ?? '3');
  const results: OwnerRunOutcome[] = [];

  const presets: OwnerPreset[] =
    requestedCondition === 'both'
      ? ['balanced', 'ten-page-batch']
      : [requestedCondition];

  for (const preset of presets) {
    const maxWaitMs = preset === 'ten-page-batch' ? 420_000 : 300_000;

    // 1) Separate cold-asset startup measurement in a fresh empty browser context
    const coldCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      results.push(
        await runSingleOwnerOcrTrial({
          context: coldCtx,
          browserName,
          browserVersion: browser.version(),
          pkgVersions,
          source,
          preset,
          phase: 'cold-startup',
          cacheState: 'cold',
          label: `phase0-${preset}-cold-startup`,
          outDir,
          maxWaitMs,
        }),
      );

      // 2) Warm-up run(s) inside the warmed context
      for (let w = 1; w <= warmupCount; w += 1) {
        results.push(
          await runSingleOwnerOcrTrial({
            context: coldCtx,
            browserName,
            browserVersion: browser.version(),
            pkgVersions,
            source,
            preset,
            phase: 'warmup',
            cacheState: 'warm',
            label: `phase0-${preset}-warmup-${w}`,
            outDir,
            maxWaitMs,
          }),
        );
      }

      // 3) Measured runs (3x) in the same warmed context
      for (let m = 1; m <= measuredCount; m += 1) {
        results.push(
          await runSingleOwnerOcrTrial({
            context: coldCtx,
            browserName,
            browserVersion: browser.version(),
            pkgVersions,
            source,
            preset,
            phase: 'measured',
            cacheState: 'warm',
            label: `phase0-${preset}-measured-${m}`,
            outDir,
            maxWaitMs,
          }),
        );
      }
    } finally {
      await coldCtx.close();
    }
  }

  const aggregates = Object.fromEntries(
    presets.map((preset) => {
      const measured = results.filter((r) => r.preset === preset && r.phase === 'measured');
      const cold = results.find((r) => r.preset === preset && r.phase === 'cold-startup') ?? null;
      return [
        preset,
        {
          coldStartup: cold
            ? {
                terminalState: cold.terminalState,
                timeToFirstResultMs: cold.timeToFirstResultMs,
                elapsedMs: cold.elapsedMs,
                uniquePageCount: cold.uniquePageCount,
                errorMessage: cold.errorMessage,
              }
            : null,
          measuredElapsed: summarizeMetric(measured.map((r) => r.elapsedMs)),
          measuredTimeToFirstResult: summarizeMetric(
            measured
              .map((r) => r.timeToFirstResultMs)
              .filter((v): v is number => v !== null),
          ),
          measuredFailures: measured.filter((r) => r.terminalState !== 'completed').length,
          uniquePageCounts: measured.map((r) => r.uniquePageCount),
        },
      ];
    }),
  );

  const summary = {
    schema: 'pdfhub-ocr-phase0-baseline-v1',
    sourceSha256: source.sha256,
    browserName,
    browserVersion: browser.version(),
    pkgVersions,
    aggregates,
    runs: results.map((r) => ({
      label: r.label,
      preset: r.preset,
      phase: r.phase,
      cacheState: r.cacheState,
      terminalState: r.terminalState,
      timeToFirstResultMs: r.timeToFirstResultMs,
      elapsedMs: r.elapsedMs,
      uniquePageCount: r.uniquePageCount,
      uiSummaryPages: r.uiSummaryPages,
      uiSummaryWords: r.uiSummaryWords,
      batchQueueStatus: r.batchQueueStatus,
      lastProgressSnapshot: r.lastProgressSnapshot,
      errorMessage: r.errorMessage,
      workerErrorsCount: r.workerErrors.length,
      pageErrorsCount: r.pageErrors.length,
    })),
  };

  await fs.writeFile(
    path.join(outDir, `phase0-benchmark-summary-${requestedCondition}.json`),
    JSON.stringify(summary, null, 2),
    'utf8',
  );
  if (requestedCondition === 'both') {
    await fs.writeFile(
      path.join(outDir, 'phase0-benchmark-summary.json'),
      JSON.stringify(summary, null, 2),
      'utf8',
    );
  }
  process.stdout.write(`OCR_PHASE0_SUMMARY ${JSON.stringify(summary)}\n`);
  expect(results.length).toBeGreaterThan(0);
});

test('Adaptive OCR deadline benchmark completes all 45 pages in alternating matched runs', async ({ browser, browserName }) => {
  test.skip(!PRIVATE_PDF_PATH || process.env.OCR_OWNER_SUITE !== 'adaptive-deadline',
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=adaptive-deadline to run this benchmark.');
  test.setTimeout(90 * 60_000);
  const source = await readVerifiedSourcePdf();
  const pkgVersions = await readPackageVersions();
  const outDir = path.join(PRIVATE_OUTPUT_DIR!, 'adaptive-deadline');
  await fs.mkdir(outDir, { recursive: true });
  const viewport = { width: 1440, height: 900 };
  const contexts = { fixed: await browser.newContext({ viewport }), adaptive: await browser.newContext({ viewport }) };
  const records: { variant: keyof typeof contexts; pair: number; result: OwnerRunOutcome }[] = [];
  const expectedPages = Array.from({ length: 45 }, (_, index) => index + 1);
  try {
    for (let pair = 0; pair < 5; pair++) {
      const phase = pair === 0 ? 'cold-startup' : pair === 1 ? 'warmup' : 'measured';
      const order = pair % 2 ? ['adaptive', 'fixed'] as const : ['fixed', 'adaptive'] as const;
      for (const variant of order) {
        const result = await runSingleOwnerOcrTrial({
          context: contexts[variant], browserName, browserVersion: browser.version(), pkgVersions, source,
          preset: 'ten-page-batch', fixedTimeout: variant === 'fixed', phase, cacheState: pair === 0 ? 'cold' : 'warm',
          label: `deadline-${pair}-${variant}`, outDir, maxWaitMs: 720_000,
        });
        records.push({ variant, pair, result });
        expect(result.terminalState, result.label).toBe('completed');
        expect(result.pageNumbersObserved, result.label).toEqual(expectedPages);
        expect(result.coverageCounts, result.label).toMatchObject({ requested: 45, completed: 45, usable: 45, timedOut: 0, incomplete: 0 });
        expect(result.ocrSettings.timeoutMs).toBe('300000');
        expect(result.ocrSettings.timeoutPerAdditionalPageMs).toBe(variant === 'fixed' ? '0' : '30000');
        expect(result.peakLiveRasterPages).toBeGreaterThan(0);
        expect(result.peakLiveRasterPages).toBeLessThanOrEqual(10);
        const diagnosticsText = result.executionDiagnostics.join('\n');
        expect(diagnosticsText).toContain(`OCR batch 1 allows ${variant === 'fixed' ? 300 : 570} seconds for 10 page(s).`);
        expect(diagnosticsText).toContain(`OCR batch 5 allows ${variant === 'fixed' ? 300 : 420} seconds for 5 page(s).`);
        expect(result.markdownSavedPath, result.label).toBeTruthy();
        const content = await fs.readFile(result.markdownSavedPath!, 'utf8');
        for (const pageNumber of expectedPages.slice(40)) {
          const body = phase2ExtractPageBody(content, pageNumber);
          expect(body, `${result.label}, page ${pageNumber}`).not.toContain('Incomplete');
          expect(body.match(/[\p{L}\p{N}]/gu)?.length ?? 0, `${result.label}, page ${pageNumber}`).toBeGreaterThan(10);
        }
      }
    }
  } finally {
    await Promise.all(Object.values(contexts).map((context) => context.close()));
  }

  const warmTimes = (variant: keyof typeof contexts) => records
    .filter(({ variant: kind, pair }) => kind === variant && pair >= 2)
    .map(({ result }) => result.elapsedMs).sort((a, b) => a - b);
  const fixedTimes = warmTimes('fixed');
  const adaptiveTimes = warmTimes('adaptive');
  const fixedMedianMs = fixedTimes[1];
  const adaptiveMedianMs = adaptiveTimes[1];
  const relativeMad = fixedTimes.map((time) => Math.abs(time - fixedMedianMs)).sort((a, b) => a - b)[1] / fixedMedianMs;
  await fs.writeFile(path.join(outDir, 'summary.json'), JSON.stringify({
    sourceSha256: source.sha256, browserVersion: browser.version(), pkgVersions, viewport,
    fixedMedianMs, adaptiveMedianMs, relativeMad, fixedTimes, adaptiveTimes,
    runs: records.map(({ variant, pair, result }) => ({ variant, pair, label: result.label, elapsedMs: result.elapsedMs, usable: result.coverageCounts?.usable })),
  }, null, 2), 'utf8');
  expect(adaptiveMedianMs).toBeLessThanOrEqual(fixedMedianMs * (1 + Math.max(relativeMad, 0.1)));
});

async function clickThumbnailByPageNumber(
  page: Page,
  pageNumber: number,
  modifiers: Array<'Control' | 'Shift'> = [],
) {
  const thumb = page.locator(`#thumbnail-${pageNumber}`);
  if (!(await thumb.isVisible())) {
    const firstThumb = page.locator('[id^="thumbnail-"]').first();
    await firstThumb.waitFor({ state: 'visible', timeout: 30_000 });
    await firstThumb.evaluate((el) => {
      let cur = el.parentElement;
      while (cur) {
        if (cur.scrollHeight > cur.clientHeight) {
          cur.scrollTop = 0;
          return;
        }
        cur = cur.parentElement;
      }
    });
    for (let step = 0; step < 80; step += 1) {
      if (await thumb.isVisible()) break;
      const anchor = page.locator('[id^="thumbnail-"]').first();
      if ((await anchor.count()) > 0) {
        await anchor.evaluate((el) => {
          let cur = el.parentElement;
          while (cur) {
            if (cur.scrollHeight > cur.clientHeight) {
              cur.scrollTop += 300;
              return;
            }
            cur = cur.parentElement;
          }
        });
      }
      await page.waitForTimeout(40);
    }
  }
  await expect(thumb).toBeVisible({ timeout: 20_000 });
  await thumb.scrollIntoViewIfNeeded();
  await thumb.click(modifiers.length > 0 ? { modifiers } : undefined);
}

test('Phase 1 gate (1/3): compiled-browser Balanced completes all 45 pages with bounded rasters and compares 25p vs 45p', async ({
  browser,
  browserName,
}) => {
  test.skip(
    !PRIVATE_PDF_PATH
      || (process.env.OCR_OWNER_SUITE !== 'phase1' && process.env.OCR_OWNER_SUITE !== 'all'),
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=phase1 to execute Phase 1 owner gates.',
  );
  test.setTimeout(60 * 60_000);

  const source = await readVerifiedSourcePdf();
  const pkgVersions = await readPackageVersions();
  const outDir = path.join(PRIVATE_OUTPUT_DIR!, 'phase1-balanced');
  await fs.mkdir(outDir, { recursive: true });

  const measuredCount = Number(process.env.OCR_OWNER_PHASE1_MEASURED_RUNS ?? '1');
  const results: OwnerRunOutcome[] = [];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

  try {
    results.push(
      await runSingleOwnerOcrTrial({
        context: ctx,
        browserName,
        browserVersion: browser.version(),
        pkgVersions,
        source,
        preset: 'balanced',
        phase: 'cold-startup',
        cacheState: 'cold',
        label: 'phase1-balanced-cold-startup',
        outDir,
        maxWaitMs: 600_000,
      }),
    );

    for (let m = 1; m <= measuredCount; m += 1) {
      results.push(
        await runSingleOwnerOcrTrial({
          context: ctx,
          browserName,
          browserVersion: browser.version(),
          pkgVersions,
          source,
          preset: 'balanced',
          phase: 'measured',
          cacheState: 'warm',
          label: `phase1-balanced-measured-${m}`,
          outDir,
          maxWaitMs: 600_000,
        }),
      );
    }
  } finally {
    await ctx.close();
  }

  for (const r of results) {
    expect(r.terminalState).toBe('completed');
    expect(r.uniquePageCount).toBe(45);
    expect(r.pageNumbersObserved).toEqual(Array.from({ length: 45 }, (_, i) => i + 1));
    expect(r.pageNumbersObserved).toContain(25);
    expect(r.pageNumbersObserved).toContain(26);
    expect(r.pageNumbersObserved).toContain(45);
    expect(r.coverageCounts).toMatchObject({
      requested: 45,
      incomplete: 0,
    });
    expect((r.coverageCounts?.completed ?? 0) + (r.coverageCounts?.blank ?? 0)).toBe(45);
    expect(r.downloadButtonLabel).toBe('Download Markdown');
    expect(r.peakLiveRasterPages).not.toBeNull();
    expect(r.peakLiveRasterPages!).toBeGreaterThanOrEqual(1);
    expect(r.peakLiveRasterPages!).toBeLessThanOrEqual(5);
    expect(r.peakLiveRasterBytes).not.toBeNull();
    expect(r.peakLiveRasterBytes!).toBeGreaterThan(0);
    expect(r.markdownSavedPath).toBeTruthy();

    const md = await fs.readFile(r.markdownSavedPath!, 'utf8');
    expect(md).toContain('## Page 1');
    expect(md).toContain('## Page 25');
    expect(md).toContain('## Page 26');
    expect(md).toContain('## Page 45');
  }

  let phase0Comparison: Record<string, unknown> | null = null;
  try {
    const rawPhase0 = await fs.readFile(
      path.join(PRIVATE_OUTPUT_DIR!, 'phase0-baseline', 'phase0-benchmark-summary-balanced.json'),
      'utf8',
    );
    const parsed0 = JSON.parse(rawPhase0) as {
      aggregates?: {
        balanced?: {
          coldStartup?: { timeToFirstResultMs?: number | null; elapsedMs?: number; uniquePageCount?: number };
          measuredTimeToFirstResult?: { medianMs?: number | null };
          measuredElapsed?: { medianMs?: number | null };
          uniquePageCounts?: number[];
        };
      };
    };
    const b0 = parsed0.aggregates?.balanced;
    if (b0) {
      const measuredRuns = results.filter((r) => r.phase === 'measured');
      const coldRun = results.find((r) => r.phase === 'cold-startup') ?? results[0]!;
      phase0Comparison = {
        phase0BalancedCold25p: b0.coldStartup ?? null,
        phase0BalancedWarm25pMedian: {
          timeToFirstResultMs: b0.measuredTimeToFirstResult?.medianMs ?? null,
          elapsed25PagesMs: b0.measuredElapsed?.medianMs ?? null,
          uniquePageCounts: b0.uniquePageCounts ?? [],
        },
        phase1BalancedCold: {
          timeToFirstResultMs: coldRun.timeToFirstResultMs,
          timeTo25PagesMs: coldRun.timeTo25PagesMs,
          elapsed45PagesMs: coldRun.elapsedMs,
          uniquePageCount: coldRun.uniquePageCount,
          peakLiveRasterPages: coldRun.peakLiveRasterPages,
          peakLiveRasterBytes: coldRun.peakLiveRasterBytes,
        },
        phase1BalancedWarmMedian: {
          timeToFirstResultMs: summarizeMetric(
            measuredRuns.map((r) => r.timeToFirstResultMs).filter((v): v is number => v !== null),
          ),
          timeTo25PagesMs: summarizeMetric(
            measuredRuns.map((r) => r.timeTo25PagesMs).filter((v): v is number => v !== null),
          ),
          elapsed45PagesMs: summarizeMetric(measuredRuns.map((r) => r.elapsedMs)),
          uniquePageCounts: measuredRuns.map((r) => r.uniquePageCount),
        },
      };
    }
  } catch {
    phase0Comparison = null;
  }

  const summary = {
    schema: 'pdfhub-ocr-phase1-balanced-v1',
    sourceSha256: source.sha256,
    browserName,
    browserVersion: browser.version(),
    pkgVersions,
    phase0Comparison,
    runs: results.map((r) => ({
      label: r.label,
      phase: r.phase,
      cacheState: r.cacheState,
      terminalState: r.terminalState,
      timeToFirstResultMs: r.timeToFirstResultMs,
      timeTo25PagesMs: r.timeTo25PagesMs,
      elapsed45PagesMs: r.elapsedMs,
      uniquePageCount: r.uniquePageCount,
      peakLiveRasterPages: r.peakLiveRasterPages,
      peakLiveRasterBytes: r.peakLiveRasterBytes,
      downloadButtonLabel: r.downloadButtonLabel,
      coverageCounts: r.coverageCounts,
      workerErrorsCount: r.workerErrors.length,
      pageErrorsCount: r.pageErrors.length,
    })),
  };

  await fs.writeFile(
    path.join(outDir, 'phase1-benchmark-summary.json'),
    JSON.stringify(summary, null, 2),
    'utf8',
  );
  process.stdout.write(`OCR_PHASE1_SUMMARY ${JSON.stringify(summary)}\n`);
});

test('Phase 1 gate (2/3): noncontiguous selection [21, 25, 44] preserves physical page numbers 22, 26, and 45', async ({
  browser,
}) => {
  test.skip(
    !PRIVATE_PDF_PATH
      || (process.env.OCR_OWNER_SUITE !== 'phase1' && process.env.OCR_OWNER_SUITE !== 'all'),
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=phase1 to execute Phase 1 owner gates.',
  );
  test.setTimeout(10 * 60_000);

  const source = await readVerifiedSourcePdf();
  const outDir = path.join(PRIVATE_OUTPUT_DIR!, 'phase1-balanced');
  await fs.mkdir(outDir, { recursive: true });

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();

  try {
    await stubNativeFilePickers(page);
    await page.goto('./');

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 20_000 }),
      page.getByRole('button', { name: 'Browse Files' }).click(),
    ]);
    await chooser.setFiles({
      name: source.fileName,
      mimeType: 'application/pdf',
      buffer: source.bytes,
    });
    await expect(page.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 60_000 });

    // Select noncontiguous physical pages 22, 26, 45 (0-based 21, 25, 44) via Thumbnails sidebar
    await clickThumbnailByPageNumber(page, 22);
    await clickThumbnailByPageNumber(page, 26, ['Control']);
    await clickThumbnailByPageNumber(page, 45, ['Control']);

    await page.getByRole('button', { name: 'OCR', exact: true }).click();
    await expect(page.getByRole('radio', { name: /selected/i })).toBeChecked();

    const advanced = page.getByTestId('ocr-run-advanced-settings');
    if ((await advanced.getAttribute('open')) === null) {
      await advanced.locator('summary').click();
    }
    await page.getByTestId('ocr-engine-select').selectOption('tesseract-js');
    await page.getByTestId('ocr-execution-preset').selectOption('balanced');
    await expect(page.getByTestId('ocr-execution-max-pages')).toHaveCount(0);
    await expect(page.getByTestId('ocr-execution-allow-large')).toHaveCount(0);

    await page.getByTestId('run-ocr-button').click();
    await expect(
      page.getByTestId('ocr-run-status').filter({ hasText: 'OCR complete.' }),
    ).toBeVisible({ timeout: 180_000 });

    const panelPeak = await page.getByTestId('ocr-panel').getAttribute('data-peak-live-raster-pages');
    expect(Number(panelPeak)).toBe(3);

    const downloadBtn = page.getByTestId('ocr-export-download-btn');
    await expect(downloadBtn).toBeEnabled();
    await expect(downloadBtn).toHaveText('Download Markdown');

    const mdText = await downloadExportText(page, 'ocr-export-tab-markdown');
    expect(mdText).toBeTruthy();
    expect(mdText).toContain('## Page 22');
    expect(mdText).toContain('## Page 26');
    expect(mdText).toContain('## Page 45');
    expect(mdText).not.toContain('## Page 1');

    const jsonText = await downloadExportText(page, 'ocr-export-tab-json');
    expect(jsonText).toBeTruthy();
    const parsed = JSON.parse(jsonText!) as {
      pages?: Array<{ pageIndex: number; pageNumber: number }>;
    };
    expect((parsed.pages ?? []).map((p) => [p.pageIndex, p.pageNumber])).toEqual([
      [21, 22],
      [25, 26],
      [44, 45],
    ]);

    await fs.writeFile(path.join(outDir, 'phase1-noncontiguous-22-26-45.md'), mdText!, 'utf8');
    await fs.writeFile(path.join(outDir, 'phase1-noncontiguous-22-26-45.ast.json'), jsonText!, 'utf8');
  } finally {
    await page.close();
    await ctx.close();
  }
});

test('Phase 1 gate (3/3): controlled batch failure reports exact affected pages, gates Download partial Markdown, and retry completes', async ({
  browser,
}) => {
  test.skip(
    !PRIVATE_PDF_PATH
      || (process.env.OCR_OWNER_SUITE !== 'phase1' && process.env.OCR_OWNER_SUITE !== 'all'),
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=phase1 to execute Phase 1 owner gates.',
  );
  test.setTimeout(10 * 60_000);

  const source = await readVerifiedSourcePdf();
  const outDir = path.join(PRIVATE_OUTPUT_DIR!, 'phase1-balanced');
  await fs.mkdir(outDir, { recursive: true });

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();

  try {
    await page.addInitScript(() => {
      const OriginalWorker = window.Worker;
      let faultFired = false;
      window.Worker = class FaultInjectingOcrWorker extends OriginalWorker {
        override postMessage(message: unknown, transfer?: Transferable[] | StructuredSerializeOptions) {
          const msg = message as {
            requestId?: string;
            type?: string;
            payload?: { pages?: Array<{ pageIndex?: number }> };
          } | null;
          if (
            !faultFired
            && msg?.type === 'RECOGNIZE_PAGES'
            && Array.isArray(msg.payload?.pages)
            && msg.payload.pages.some((p) => (p.pageIndex ?? -1) >= 5)
          ) {
            faultFired = true;
            queueMicrotask(() => {
              this.dispatchEvent(
                new MessageEvent('message', {
                  data: {
                    requestId: msg.requestId,
                    type: 'ERROR',
                    payload: {
                      message: 'Controlled synthetic batch 2 failure on pages 6-10.',
                      code: 'CONTROLLED_BATCH_FAILURE',
                    },
                  },
                }),
              );
            });
            return;
          }
          if (transfer !== undefined) {
            super.postMessage(message, transfer as Transferable[]);
          } else {
            super.postMessage(message);
          }
        }
      } as typeof Worker;
    });

    await stubNativeFilePickers(page);
    await page.goto('./');

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 20_000 }),
      page.getByRole('button', { name: 'Browse Files' }).click(),
    ]);
    await chooser.setFiles({
      name: source.fileName,
      mimeType: 'application/pdf',
      buffer: source.bytes,
    });
    await expect(page.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 60_000 });

    // Select physical pages 1..10 (2 balanced batches of 5)
    await clickThumbnailByPageNumber(page, 1);
    await clickThumbnailByPageNumber(page, 10, ['Shift']);

    await page.getByRole('button', { name: 'OCR', exact: true }).click();
    await expect(page.getByRole('radio', { name: /selected/i })).toBeChecked();

    const advanced = page.getByTestId('ocr-run-advanced-settings');
    if ((await advanced.getAttribute('open')) === null) {
      await advanced.locator('summary').click();
    }
    await page.getByTestId('ocr-engine-select').selectOption('tesseract-js');
    await page.getByTestId('ocr-pipeline-mode-select').selectOption('worker-ocr');
    await page.getByTestId('ocr-execution-preset').selectOption('balanced');

    await page.getByTestId('run-ocr-button').click();

    await expect(page.getByTestId('ocr-run-error')).toBeVisible({ timeout: 180_000 });
    await expect(page.getByTestId('ocr-run-error')).toContainText('6, 7, 8, 9, 10');

    await expect(page.getByTestId('ocr-export-coverage-count')).toHaveText('5/10 page(s)');
    await expect(page.getByTestId('ocr-export-incomplete-pages')).toContainText('6, 7, 8, 9, 10');

    const downloadBtn = page.getByTestId('ocr-export-download-btn');
    await expect(downloadBtn).toBeEnabled();
    await expect(downloadBtn).toHaveText('Download partial Markdown');

    const partialMd = await downloadExportText(page, 'ocr-export-tab-markdown');
    expect(partialMd).toBeTruthy();
    expect(partialMd).toContain('## Page 1');
    expect(partialMd).toContain('## Page 5');
    expect(partialMd).toContain('> [Page 6 — Incomplete');
    expect(partialMd).toContain('> [Page 10 — Incomplete');
    await fs.writeFile(path.join(outDir, 'phase1-controlled-failure-partial.md'), partialMd!, 'utf8');

    // Retry ONLY incomplete pages (6..10)
    await page.getByTestId('ocr-export-retry-incomplete-btn').click();
    await expect(
      page.getByTestId('ocr-run-status').filter({ hasText: 'OCR complete.' }),
    ).toBeVisible({ timeout: 180_000 });

    await expect(page.getByTestId('ocr-export-coverage-count')).toHaveText('10/10 page(s)');
    await expect(page.getByTestId('ocr-export-incomplete-pages')).toHaveCount(0);
    await expect(downloadBtn).toBeEnabled();
    await expect(downloadBtn).toHaveText('Download Markdown');

    const recoveredMd = await downloadExportText(page, 'ocr-export-tab-markdown');
    expect(recoveredMd).toBeTruthy();
    for (let p = 1; p <= 10; p += 1) {
      expect(recoveredMd).toContain(`## Page ${p}`);
      expect(recoveredMd).not.toContain(`> [Page ${p} — Incomplete`);
    }
    await fs.writeFile(path.join(outDir, 'phase1-controlled-failure-recovered.md'), recoveredMd!, 'utf8');
  } finally {
    await page.close();
    await ctx.close();
  }
});

interface Phase2WitnessAnchor {
  id: string;
  label: string;
  text: string;
}

interface Phase2DerivationStep {
  id: string;
  label: string;
}

interface Phase2WitnessDoc {
  referenceWitnessSet: [
    {
      physicalPageNumber: number;
      transform1x: number[];
      anchorsInSourceOrder: Phase2WitnessAnchor[];
    },
    {
      physicalPageNumber: number;
      transform1x: number[];
      derivationSequence: Phase2DerivationStep[];
    },
    ...unknown[],
  ];
}

function phase2NormalizeText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function phase2ExtractPageBody(markdown: string, physicalPageNumber: number): string {
  const escaped = String(physicalPageNumber);
  const startMatch = new RegExp(`^##\\s+Page\\s+${escaped}\\b`, 'm').exec(markdown);
  if (!startMatch) {
    return physicalPageNumber === 1 ? markdown.replace(/^##\s+Page\s+1\b\s*/i, '') : '';
  }
  const afterHeader = markdown.slice(startMatch.index + startMatch[0].length);
  const nextPage = /^##\s+Page\s+\d+\b/m.exec(afterHeader);
  return (nextPage ? afterHeader.slice(0, nextPage.index) : afterHeader).trim();
}

function phase2ScorePage1Anchors(
  page1Body: string,
  anchors: readonly Phase2WitnessAnchor[],
) {
  const nmd = phase2NormalizeText(page1Body);
  const mdWords = nmd ? nmd.split(' ') : [];
  const wordOffsets: number[] = [];
  let cursor = 0;
  for (const w of mdWords) {
    wordOffsets.push(cursor);
    cursor += w.length + 1;
  }

  const hits = anchors.map((anchor) => {
    const na = phase2NormalizeText(anchor.text);
    const wordRegex = new RegExp(
      `(?:^| )${na.replace(/[.*+?^$|()[\]\\]/g, '\\$&')}(?:$| )`,
    );
    const exactMatch = wordRegex.exec(nmd);
    if (exactMatch) {
      const pos = exactMatch.index + (exactMatch[0].startsWith(' ') ? 1 : 0);
      return { id: anchor.id, matched: true, pos, method: 'exact' as const };
    }

    const aWords = na.split(' ').filter(Boolean);
    const aSet = new Set(aWords);
    let bestScore = -1;
    let bestIdx = -1;
    const win = Math.max(1, aWords.length);
    for (let i = 0; i < mdWords.length; i += 1) {
      if (!aSet.has(mdWords[i]!) || mdWords[i]!.length < 3) continue;
      let wordHits = 0;
      const seen = new Set<string>();
      for (let k = 0; k < win && i + k < mdWords.length; k += 1) {
        const w = mdWords[i + k]!;
        if (aSet.has(w) && !seen.has(w)) {
          seen.add(w);
          wordHits += 1;
        }
      }
      const startBonus =
        (mdWords[i] === aWords[0] ? 3 : 0)
        + (mdWords[i + 1] === aWords[1] ? 3 : 0)
        + (mdWords[i + 2] === aWords[2] ? 2 : 0);
      const total = wordHits + startBonus;
      if (total > bestScore) {
        bestScore = total;
        bestIdx = i;
      }
    }

    const minOverlap = Math.max(2, Math.ceil(aSet.size * 0.5));
    const matched = bestIdx >= 0 && bestScore >= minOverlap;
    return {
      id: anchor.id,
      matched,
      pos: matched ? wordOffsets[bestIdx]! : -1,
      method: 'anchored-window' as const,
    };
  });

  let orderedPairs = 0;
  for (let i = 0; i < hits.length; i += 1) {
    for (let j = i + 1; j < hits.length; j += 1) {
      if (hits[i]!.pos !== -1 && hits[j]!.pos !== -1 && hits[i]!.pos < hits[j]!.pos) {
        orderedPairs += 1;
      }
    }
  }

  return {
    allMatched: hits.every((h) => h.matched),
    orderedPairs,
    totalPairs: (hits.length * (hits.length - 1)) / 2,
    hits: hits.map((h) => ({ id: h.id, matched: h.matched, pos: h.pos, method: h.method })),
  };
}

function phase2ScorePage4Derivation(
  page4Body: string,
  derivationSequence: readonly Phase2DerivationStep[],
) {
  const nmd = phase2NormalizeText(page4Body);
  const positions = derivationSequence.map((step) => {
    const lbl = step.label.toLowerCase();
    const token =
      lbl.includes('case i') && !lbl.includes('case ii')
        ? 'case i'
        : lbl.includes('case ii')
          ? 'case ii'
          : lbl.includes('disc')
            ? 'disc'
            : lbl.includes('spherical')
              ? 'spherical shell'
              : 'solid sphere';
    const m = new RegExp(`(?:^| )${token}(?:$| )`).exec(nmd);
    const pos = m ? m.index + (m[0].startsWith(' ') ? 1 : 0) : -1;
    return { id: step.id, pos };
  });

  const strictlyIncreasing = positions.every(
    (entry, idx) => entry.pos !== -1 && (idx === 0 || positions[idx - 1]!.pos < entry.pos),
  );

  return {
    strictlyIncreasing,
    steps: positions,
  };
}

test('Phase 2 gate (1/2): replays saved 45p real OCR blocks before vs after viewport projection with order-only change', async () => {
  test.skip(
    !PRIVATE_PDF_PATH
      || (process.env.OCR_OWNER_SUITE !== 'phase2' && process.env.OCR_OWNER_SUITE !== 'all'),
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=phase2 to execute Phase 2 owner gates.',
  );
  test.setTimeout(120_000);

  const source = await readVerifiedSourcePdf();
  const witnessRaw = await fs.readFile(
    path.join(PRIVATE_OUTPUT_DIR!, 'phase0-witness-and-scoring.json'),
    'utf8',
  );
  const witness = JSON.parse(witnessRaw) as Phase2WitnessDoc;
  const page1Witness = witness.referenceWitnessSet[0];
  const page4Witness = witness.referenceWitnessSet[1];

  const suppliedMd = await fs.readFile(
    path.join(PRIVATE_OUTPUT_DIR!, 'phase0-baseline', 'phase0-balanced-measured-1.md'),
    'utf8',
  );
  const savedEnvelope = JSON.parse(
    await fs.readFile(
      path.join(PRIVATE_OUTPUT_DIR!, 'phase1-balanced', 'phase1-balanced-measured-1.project-ocr-result.json'),
      'utf8',
    ),
  ) as { result?: Record<string, unknown> } & Record<string, unknown>;
  const savedResult = (savedEnvelope.result ?? savedEnvelope) as {
    documentFingerprint: string;
    pages: Array<{
      pageIndex: number;
      pageNumber: number;
      geometryProvenance?: string;
      viewportTransform?: number[];
      blocks: Array<{ id?: string } & Record<string, unknown>>;
    } & Record<string, unknown>>;
  } & Record<string, unknown>;

  expect(savedResult.pages).toHaveLength(45);

  const outDir = path.join(PRIVATE_OUTPUT_DIR!, 'phase2-reading-order');
  await fs.mkdir(outDir, { recursive: true });

  const suppliedPage1Score = phase2ScorePage1Anchors(
    phase2ExtractPageBody(suppliedMd, 1),
    page1Witness.anchorsInSourceOrder,
  );
  expect(suppliedPage1Score.orderedPairs).toBe(0);

  const suppliedPage4Score = phase2ScorePage4Derivation(
    phase2ExtractPageBody(suppliedMd, 4),
    page4Witness.derivationSequence,
  );
  expect(suppliedPage4Score.strictlyIncreasing).toBe(false);

  const { existsSync } = await import('node:fs');
  const frontendRoot = existsSync(path.resolve(process.cwd(), 'vite.config.ts'))
    ? process.cwd()
    : path.resolve(process.cwd(), 'frontend');
  const { createServer } = await import('vite');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');

  const viteServer = await createServer({
    root: frontendRoot,
    configFile: path.resolve(frontendRoot, 'vite.config.ts'),
    server: { middlewareMode: true },
    optimizeDeps: { noDiscovery: true },
    logLevel: 'silent',
  });

  const pdfDoc = await getDocument({ data: new Uint8Array(source.bytes), disableWorker: true }).promise;

  try {
    const recoveryMod = (await viteServer.ssrLoadModule('/src/core/ocr/ocrViewportRecovery.ts')) as {
      recoverOcrResultViewportsFromPdf: (input: {
        result: typeof savedResult;
        document: unknown;
        sourceDocumentFingerprint: string;
        expectedPageCount: number;
      }) => Promise<{ result: typeof savedResult | null; recoveredPageCount: number }>;
    };
    const sorterMod = (await viteServer.ssrLoadModule('/src/core/ocr/layout/readingOrderSorter.ts')) as {
      sortPageBlocksInReadingOrder: <T extends Record<string, unknown>>(page: T) => T;
    };
    const exporterMod = (await viteServer.ssrLoadModule('/src/core/ocr/export/ocrStructuredDocumentExporter.ts')) as {
      exportOcrToMarkdown: (result: typeof savedResult) => string;
      exportOcrToJson: (result: typeof savedResult) => string;
    };

    // Strip any already-captured viewportTransform so replaying post-Phase-2 archives
    // still verifies legacy missing-viewport recovery exclusively from the source PDF.
    const legacyWithoutViewport = {
      ...savedResult,
      pages: savedResult.pages.map((p) => {
        const clone = { ...p };
        delete clone.viewportTransform;
        return clone;
      }),
    };

    // Recover scale-one PDF.js viewport transforms exclusively from the matching source PDF
    const recovered = await recoveryMod.recoverOcrResultViewportsFromPdf({
      result: legacyWithoutViewport,
      document: pdfDoc,
      sourceDocumentFingerprint: savedResult.documentFingerprint,
      expectedPageCount: 45,
    });
    expect(recovered.recoveredPageCount).toBe(45);
    expect(recovered.result).toBeTruthy();
    const projectedResult = recovered.result!;
    for (const p of projectedResult.pages) {
      expect(p.viewportTransform).toEqual(page1Witness.transform1x);
    }

    // Isolate sorter timing across all 45 pages AND verify reversed input converges to identical order
    const scrambledResult = {
      ...projectedResult,
      pages: projectedResult.pages.map((p) => ({
        ...p,
        blocks: [...p.blocks].reverse(),
      })),
    };

    const sortStart = globalThis.performance.now();
    const sortedPages = projectedResult.pages.map((p) => sorterMod.sortPageBlocksInReadingOrder(p));
    const sorterElapsedMs = Number((globalThis.performance.now() - sortStart).toFixed(2));

    const scrambledSortedPages = scrambledResult.pages.map((p) => sorterMod.sortPageBlocksInReadingOrder(p));

    // Verify ONLY block order changed across all 45 pages (IDs, text, cells, bounds, words, lines invariant)
    const stripOrder = (blocks: Array<{ id?: string } & Record<string, unknown>>) =>
      blocks
        .map((b) => JSON.stringify(b))
        .sort();

    for (let i = 0; i < 45; i += 1) {
      const beforePage = savedResult.pages[i]!;
      const afterPage = sortedPages[i]!;
      const scrambledAfterPage = scrambledSortedPages[i]!;
      expect(afterPage.blocks.map((b) => b.id)).toEqual(scrambledAfterPage.blocks.map((b) => b.id));
      expect(afterPage.blocks).toHaveLength(beforePage.blocks.length);
      expect(stripOrder(afterPage.blocks)).toEqual(stripOrder(beforePage.blocks));
    }

    const exportStart = globalThis.performance.now();
    const replayMd = exporterMod.exportOcrToMarkdown(projectedResult);
    const replayJson = exporterMod.exportOcrToJson(projectedResult);
    const exportElapsedMs = Number((globalThis.performance.now() - exportStart).toFixed(2));

    await fs.writeFile(path.join(outDir, 'phase2-replay.md'), replayMd, 'utf8');
    await fs.writeFile(path.join(outDir, 'phase2-replay.ast.json'), replayJson, 'utf8');

    const replayPage1Score = phase2ScorePage1Anchors(
      phase2ExtractPageBody(replayMd, 1),
      page1Witness.anchorsInSourceOrder,
    );
    expect(replayPage1Score.allMatched).toBe(true);
    expect(replayPage1Score.orderedPairs).toBe(10);

    const replayPage4Score = phase2ScorePage4Derivation(
      phase2ExtractPageBody(replayMd, 4),
      page4Witness.derivationSequence,
    );
    expect(replayPage4Score.strictlyIncreasing).toBe(true);

    const replaySummary = {
      schema: 'pdfhub-ocr-phase2-replay-v1',
      sourceSha256: source.sha256,
      pageCount: 45,
      recoveredPageCount: recovered.recoveredPageCount,
      blockOrderOnlyChanged: true,
      sorterElapsedMs,
      exportElapsedMs,
      suppliedBaseline: {
        page1Score: suppliedPage1Score,
        page4Derivation: suppliedPage4Score,
      },
      afterProjectionReplay: {
        page1Score: replayPage1Score,
        page4Derivation: replayPage4Score,
      },
    };
    await fs.writeFile(
      path.join(outDir, 'phase2-replay-summary.json'),
      JSON.stringify(replaySummary, null, 2),
      'utf8',
    );
    process.stdout.write(`OCR_PHASE2_REPLAY_SUMMARY ${JSON.stringify(replaySummary)}\n`);
  } finally {
    await pdfDoc.destroy();
    await viteServer.close();
  }
});

test('Phase 2 gate (2/2): fresh compiled-browser 45p Balanced Markdown download confirms 10/10 Page 1 pairs and Page 4 sequence', async ({
  browser,
  browserName,
}) => {
  test.skip(
    !PRIVATE_PDF_PATH
      || (process.env.OCR_OWNER_SUITE !== 'phase2' && process.env.OCR_OWNER_SUITE !== 'all'),
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=phase2 to execute Phase 2 owner gates.',
  );
  test.setTimeout(30 * 60_000);

  const source = await readVerifiedSourcePdf();
  const pkgVersions = await readPackageVersions();
  const witnessRaw = await fs.readFile(
    path.join(PRIVATE_OUTPUT_DIR!, 'phase0-witness-and-scoring.json'),
    'utf8',
  );
  const witness = JSON.parse(witnessRaw) as Phase2WitnessDoc;
  const page1Witness = witness.referenceWitnessSet[0];
  const page4Witness = witness.referenceWitnessSet[1];

  const outDir = path.join(PRIVATE_OUTPUT_DIR!, 'phase2-reading-order');
  await fs.mkdir(outDir, { recursive: true });

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let outcome: OwnerRunOutcome;
  try {
    outcome = await runSingleOwnerOcrTrial({
      context: ctx,
      browserName,
      browserVersion: browser.version(),
      pkgVersions,
      source,
      preset: 'balanced',
      phase: 'measured',
      cacheState: 'cold',
      label: 'phase2-balanced-fresh-1',
      outDir,
      maxWaitMs: 600_000,
    });
  } finally {
    await ctx.close();
  }

  expect(outcome.terminalState).toBe('completed');
  expect(outcome.uniquePageCount).toBe(45);
  expect(outcome.pageErrors).toEqual([]);
  const fatalWorkerErrors = outcome.workerErrors.filter((msg) =>
    /uncaught|unhandled|fatal|abort|typeerror|referenceerror/i.test(msg),
  );
  expect(fatalWorkerErrors).toEqual([]);
  expect(outcome.downloadButtonLabel).toBe('Download Markdown');
  expect(outcome.markdownSavedPath).toBeTruthy();
  expect(outcome.jsonSavedPath).toBeTruthy();

  const freshMd = await fs.readFile(outcome.markdownSavedPath!, 'utf8');
  const freshAst = JSON.parse(await fs.readFile(outcome.jsonSavedPath!, 'utf8')) as {
    pages: Array<{
      pageNumber: number;
      geometryProvenance?: string;
      viewportTransform?: number[];
    }>;
  };
  expect(freshAst.pages).toHaveLength(45);
  for (const p of freshAst.pages) {
    expect(p.geometryProvenance).toBe('pdf-user-space-v2');
    expect(p.viewportTransform).toEqual(page1Witness.transform1x);
  }

  const freshPage1Score = phase2ScorePage1Anchors(
    phase2ExtractPageBody(freshMd, 1),
    page1Witness.anchorsInSourceOrder,
  );
  expect(freshPage1Score.allMatched).toBe(true);
  expect(freshPage1Score.orderedPairs).toBe(10);

  const freshPage4Score = phase2ScorePage4Derivation(
    phase2ExtractPageBody(freshMd, 4),
    page4Witness.derivationSequence,
  );
  expect(freshPage4Score.strictlyIncreasing).toBe(true);

  const summary = {
    schema: 'pdfhub-ocr-phase2-browser-v1',
    sourceSha256: source.sha256,
    browserName,
    browserVersion: browser.version(),
    pkgVersions,
    terminalState: outcome.terminalState,
    uniquePageCount: outcome.uniquePageCount,
    timeToFirstResultMs: outcome.timeToFirstResultMs,
    timeTo25PagesMs: outcome.timeTo25PagesMs,
    elapsed45PagesMs: outcome.elapsedMs,
    peakLiveRasterPages: outcome.peakLiveRasterPages,
    peakLiveRasterBytes: outcome.peakLiveRasterBytes,
    page1Score: freshPage1Score,
    page4Derivation: freshPage4Score,
    workerErrorsCount: outcome.workerErrors.length,
    pageErrorsCount: outcome.pageErrors.length,
  };
  await fs.writeFile(
    path.join(outDir, 'phase2-browser-summary.json'),
    JSON.stringify(summary, null, 2),
    'utf8',
  );
  process.stdout.write(`OCR_PHASE2_BROWSER_SUMMARY ${JSON.stringify(summary)}\n`);
});

interface Phase3ProseExcerpt {
  physicalPageNumber: number;
  printedPageNumber: number;
  roiNormalizedTopOrigin: { x: number; y: number; width: number; height: number };
  wordCount: number;
  referenceText: string;
  mathTokens?: string[];
  proseSubBoxesNormalizedTopOrigin?: {
    includeBoxes?: Array<{ x: number; y: number; width: number; height: number }>;
    includePolygons?: Array<Array<[number, number]>>;
    excludeBoxes?: Array<{ x: number; y: number; width: number; height: number }>;
  };
}

interface Phase3WitnessConfig {
  phase3ProseExcerpts: Record<string, Phase3ProseExcerpt>;
}

interface Phase3OcrCandidateSpec {
  id: string;
  label: string;
  rasterScale: number;
  preprocessingMode: 'none' | 'contrast' | 'sauvola' | 'unsharp-sauvola';
}

interface Phase3PageScore {
  pageNumber: number;
  refChars: number;
  hypChars: number;
  charEdits: number;
  cer: number;
  refWords: number;
  hypWords: number;
  wordEdits: number;
  wer: number;
  mathHits: number;
  mathTotal: number;
  geometryValid: boolean;
  usableText: boolean;
  singlePageRecognitionMs: number | null;
}

interface Phase3CandidateOutcome {
  id: string;
  label: string;
  rasterScale: number;
  preprocessingMode: Phase3OcrCandidateSpec['preprocessingMode'];
  pagesRequested: number[];
  batchElapsedMs: number;
  medianRecognitionMs: number;
  peakLiveRasterPages: number | null;
  peakLiveRasterBytes: number | null;
  workerErrorsCount: number;
  pageErrorsCount: number;
  geometryAllValid: boolean;
  everyExcerptUsable: boolean;
  aggregateCer: number;
  aggregateWer: number;
  meanCer: number;
  meanWer: number;
  mathHits: number;
  mathTotal: number;
  perPage: Phase3PageScore[];
}

function phase3NormalizeScoredText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function phase3Levenshtein<T>(a: readonly T[], b: readonly T[]): number {
  const m = a.length;
  const n = b.length;
  let dp = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const next = [i];
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      next.push(Math.min(next[j - 1]! + 1, dp[j]! + 1, dp[j - 1]! + cost));
    }
    dp = next;
  }
  return dp[n]!;
}

function phase3PointInBox(
  nx: number,
  ny: number,
  box: { x: number; y: number; width: number; height: number },
  pad: number,
): boolean {
  return (
    nx >= box.x - pad
    && nx <= box.x + box.width + pad
    && ny >= box.y - pad
    && ny <= box.y + box.height + pad
  );
}

function phase3DistToSegmentSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const qx = ax + t * dx;
  const qy = ay + t * dy;
  return (px - qx) ** 2 + (py - qy) ** 2;
}

function phase3PointNearPolygon(
  nx: number,
  ny: number,
  poly: ReadonlyArray<readonly [number, number]>,
  pad: number,
): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i]![0];
    const yi = poly[i]![1];
    const xj = poly[j]![0];
    const yj = poly[j]![1];
    const intersects =
      ((yi > ny) !== (yj > ny))
      && (nx < ((xj - xi) * (ny - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersects) inside = !inside;
    if (pad > 0 && phase3DistToSegmentSq(nx, ny, xi, yi, xj, yj) <= pad * pad) {
      return true;
    }
  }
  return inside;
}

function phase3WordInProseSubBoxes(
  nx: number,
  ny: number,
  excerpt: Phase3ProseExcerpt,
  pad = 0.004,
): boolean {
  const sb = excerpt.proseSubBoxesNormalizedTopOrigin;
  if (!sb) {
    return phase3PointInBox(nx, ny, excerpt.roiNormalizedTopOrigin, pad);
  }
  if ((sb.excludeBoxes ?? []).some((b) => phase3PointInBox(nx, ny, b, 0))) {
    return false;
  }
  const hasInclude = (sb.includeBoxes?.length ?? 0) + (sb.includePolygons?.length ?? 0) > 0;
  if (!hasInclude) {
    return phase3PointInBox(nx, ny, excerpt.roiNormalizedTopOrigin, pad);
  }
  return (
    (sb.includeBoxes ?? []).some((b) => phase3PointInBox(nx, ny, b, pad))
    || (sb.includePolygons ?? []).some((p) => phase3PointNearPolygon(nx, ny, p, pad))
  );
}

function phase3OrderAndScorePage(
  page: {
    pageIndex: number;
    pageNumber: number;
    width: number;
    height: number;
    geometryProvenance?: string;
    viewportTransform?: number[];
    words?: Array<{ id: string; text: string; bbox: { x: number; y: number; width: number; height: number } }>;
    blocks?: Array<{
      id?: string;
      text?: string;
      rect?: { x: number; y: number; width: number; height: number };
      bbox?: { x: number; y: number; width: number; height: number };
      wordIds?: string[];
    }>;
  },
  sortedBlocks: Array<{
    id?: string;
    text?: string;
    rect?: { x: number; y: number; width: number; height: number };
    bbox?: { x: number; y: number; width: number; height: number };
    wordIds?: string[];
  }>,
  excerpt: Phase3ProseExcerpt,
  singlePageRecognitionMs: number | null,
): Phase3PageScore {
  const pageNum = page.pageIndex + 1;
  const pw = page.width || 468;
  const ph = page.height || 720;

  // Validate raster-to-PDF geometry preservation on every word & page metadata
  const validTransform =
    page.geometryProvenance === 'pdf-user-space-v2'
    && Array.isArray(page.viewportTransform)
    && page.viewportTransform.length === 6
    && page.viewportTransform.every((n) => Number.isFinite(n));
  const words = page.words ?? [];
  const validWordBounds = words.every((wd) => {
    const b = wd.bbox;
    return (
      Number.isFinite(b.x)
      && Number.isFinite(b.y)
      && Number.isFinite(b.width)
      && Number.isFinite(b.height)
      && b.width >= 0
      && b.height >= 0
      && b.x >= -5
      && b.y >= -5
      && b.x + b.width <= pw + 5
      && b.y + b.height <= ph + 5
    );
  });
  const geometryValid = Boolean(validTransform && validWordBounds);

  // Group words under their tightest sorted block and preserve Tesseract intra-block order
  const wordOwner = new Map<string, { bIdx: number; area: number }>();
  sortedBlocks.forEach((blk, bIdx) => {
    const r = blk.rect ?? blk.bbox ?? { x: 0, y: 0, width: pw, height: ph };
    const area = Math.max(1, r.width * r.height);
    for (const wid of blk.wordIds ?? []) {
      const prev = wordOwner.get(wid);
      if (!prev || area < prev.area * 0.6) {
        wordOwner.set(wid, { bIdx, area });
      }
    }
  });

  const orderedWords = words
    .map((wd, origIdx) => ({ wd, bIdx: wordOwner.get(wd.id)?.bIdx ?? 9999, origIdx }))
    .sort((a, b) => (a.bIdx - b.bIdx) || (a.origIdx - b.origIdx))
    .map((entry) => entry.wd);

  const vt = page.viewportTransform ?? [1, 0, 0, -1, 0, ph];
  const matchedWords = orderedWords.filter((wd) => {
    const cx = wd.bbox.x + wd.bbox.width / 2;
    const cy = wd.bbox.y + wd.bbox.height / 2;
    const dispX = vt[0]! * cx + vt[2]! * cy + vt[4]!;
    const dispY = vt[1]! * cx + vt[3]! * cy + vt[5]!;
    return phase3WordInProseSubBoxes(dispX / pw, dispY / ph, excerpt, 0.004);
  });

  const normRef = phase3NormalizeScoredText(excerpt.referenceText);
  const normHyp = phase3NormalizeScoredText(matchedWords.map((w) => w.text).join(' '));
  const charEdits = phase3Levenshtein(Array.from(normRef), Array.from(normHyp));
  const refTok = normRef ? normRef.split(' ') : [];
  const hypTok = normHyp ? normHyp.split(' ') : [];
  const wordEdits = phase3Levenshtein(refTok, hypTok);

  const fullText = (sortedBlocks.map((b) => b.text ?? '').join(' ') || words.map((w) => w.text).join(' '))
    .normalize('NFKC');
  const mathTokens = excerpt.mathTokens ?? [];
  const mathHits = mathTokens.filter((tok) => fullText.includes(tok.normalize('NFKC'))).length;

  return {
    pageNumber: pageNum,
    refChars: normRef.length,
    hypChars: normHyp.length,
    charEdits,
    cer: normRef.length > 0 ? charEdits / normRef.length : 0,
    refWords: refTok.length,
    hypWords: hypTok.length,
    wordEdits,
    wer: refTok.length > 0 ? wordEdits / refTok.length : 0,
    mathHits,
    mathTotal: mathTokens.length,
    geometryValid,
    usableText: hypTok.length >= 10 && normHyp.length >= 30,
    singlePageRecognitionMs,
  };
}

async function runPhase3ControlledTrial(input: {
  context: import('@playwright/test').BrowserContext;
  source: Awaited<ReturnType<typeof readVerifiedSourcePdf>>;
  spec: Phase3OcrCandidateSpec;
  pageNumbers: number[];
  excerpts: Record<string, Phase3ProseExcerpt>;
  outDir: string;
  phaseLabel: string;
  measureSinglePageTimings?: boolean;
}): Promise<Phase3CandidateOutcome> {
  const { default: JSZip } = await import('jszip');
  const { existsSync } = await import('node:fs');
  const frontendRoot = existsSync(path.resolve(process.cwd(), 'vite.config.ts'))
    ? process.cwd()
    : path.resolve(process.cwd(), 'frontend');
  const { createServer } = await import('vite');
  const viteServer = await createServer({
    root: frontendRoot,
    configFile: path.resolve(frontendRoot, 'vite.config.ts'),
    server: { middlewareMode: true },
    optimizeDeps: { noDiscovery: true },
    logLevel: 'silent',
  });
  const sorterMod = (await viteServer.ssrLoadModule('/src/core/ocr/layout/readingOrderSorter.ts')) as {
    sortOcrBlocksInReadingOrder: <T extends Record<string, unknown>>(
      blocks: T[],
      options?: Record<string, unknown>,
    ) => T[];
  };

  const runBatchOrSingle = async (pagesToSelect: number[]) => {
    const page = await input.context.newPage();
    const workerErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('worker', (worker) => {
      worker.on('console', (msg) => {
        if (msg.type() === 'error') workerErrors.push(msg.text());
      });
    });

    try {
      await stubNativeFilePickers(page);
      await page.goto('./');

      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 20_000 }),
        page.getByRole('button', { name: 'Browse Files' }).click(),
      ]);
      await chooser.setFiles({
        name: input.source.fileName,
        mimeType: 'application/pdf',
        buffer: input.source.bytes,
      });
      await expect(page.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 60_000 });

      if (pagesToSelect.length === 1) {
        await clickThumbnailByPageNumber(page, pagesToSelect[0]!);
        await page.getByRole('button', { name: 'OCR', exact: true }).click();
        const currentLabel = page.getByTestId('ocr-page-scope').locator('label', { hasText: 'Current' });
        await currentLabel.click();
        await expect(page.getByRole('radio', { name: /current/i })).toBeChecked();
        await expect(currentLabel).toContainText(`Page ${pagesToSelect[0]!}`);
      } else {
        for (let i = 0; i < pagesToSelect.length; i += 1) {
          await clickThumbnailByPageNumber(
            page,
            pagesToSelect[i]!,
            i === 0 ? (pagesToSelect[0] === 1 ? ['Control'] : []) : ['Control'],
          );
        }

        await page.getByRole('button', { name: 'OCR', exact: true }).click();
        await expect(page.getByRole('radio', { name: /selected/i })).toBeChecked();
      }

      const advanced = page.getByTestId('ocr-run-advanced-settings');
      if ((await advanced.getAttribute('open')) === null) {
        await advanced.locator('summary').click();
      }
      await page.getByTestId('ocr-engine-select').selectOption('tesseract-js');
      await page.getByTestId('ocr-pipeline-mode-select').selectOption('worker-ocr');
      await page.getByTestId('ocr-execution-preset').selectOption('balanced');

      // Override ONLY rasterScale and preprocessingMode while keeping engine, model, profile, segmentation, multiPass fixed
      await page.getByTestId('ocr-execution-scale').fill(String(input.spec.rasterScale));
      await page.getByTestId('ocr-execution-preprocessing').selectOption(input.spec.preprocessingMode);

      const t0 = globalThis.performance.now();
      await page.getByTestId('run-ocr-button').click();
      await expect(
        page.getByTestId('ocr-run-status').filter({ hasText: 'OCR complete.' }),
      ).toBeVisible({ timeout: 300_000 });
      const elapsedMs = Number((globalThis.performance.now() - t0).toFixed(2));

      const panel = page.getByTestId('ocr-panel');
      const peakPagesAttr = await panel.getAttribute('data-peak-live-raster-pages');
      const peakBytesAttr = await panel.getAttribute('data-peak-live-raster-bytes');

      let projectOcrResult: {
        pages: Array<{
          pageIndex: number;
          pageNumber: number;
          width: number;
          height: number;
          geometryProvenance?: string;
          viewportTransform?: number[];
          orientationDeg?: number;
          words?: Array<{ id: string; text: string; bbox: { x: number; y: number; width: number; height: number } }>;
          blocks?: Array<{
            id?: string;
            text?: string;
            rect?: { x: number; y: number; width: number; height: number };
            bbox?: { x: number; y: number; width: number; height: number };
            wordIds?: string[];
          }>;
        }>;
      } | null = null;

      if (pagesToSelect.length > 1) {
        await page.getByRole('tab', { name: 'Write' }).click();
        const saveBtn = page.getByRole('button', { name: 'Save Project' });
        await expect(saveBtn).toBeEnabled({ timeout: 20_000 });
        const [zipDownload] = await Promise.all([
          page.waitForEvent('download', { timeout: 45_000 }),
          saveBtn.click(),
        ]);
        const stream = await zipDownload.createReadStream();
        const chunks: Buffer[] = [];
        for await (const ch of stream!) chunks.push(Buffer.from(ch));
        await zipDownload.delete();
        const zip = await JSZip.loadAsync(Buffer.concat(chunks));
        const manifestEntry = zip.file('ocr/manifest.json');
        const resultEntry = zip.file('ocr/result.json');
        const manifest = manifestEntry ? (JSON.parse(await manifestEntry.async('text')) as Record<string, unknown>) : null;
        if (resultEntry) {
          const parsedResult = JSON.parse(await resultEntry.async('text')) as typeof projectOcrResult;
          projectOcrResult = parsedResult ?? null;
          await fs.writeFile(
            path.join(input.outDir, `${input.phaseLabel}-${input.spec.id}.project-ocr-result.json`),
            JSON.stringify({ manifest, result: parsedResult }, null, 2),
            'utf8',
          );
        }
      }

      return {
        elapsedMs,
        peakLiveRasterPages: peakPagesAttr !== null ? Number(peakPagesAttr) : null,
        peakLiveRasterBytes: peakBytesAttr !== null ? Number(peakBytesAttr) : null,
        workerErrorsCount: workerErrors.length,
        pageErrorsCount: pageErrors.length,
        projectOcrResult,
      };
    } finally {
      await page.close();
    }
  };

  try {
    const batch = await runBatchOrSingle(input.pageNumbers);
    expect(batch.projectOcrResult).toBeTruthy();

    const perPageTimings = new Map<number, number>();
    if (input.measureSinglePageTimings) {
      for (const pNum of input.pageNumbers) {
        const single = await runBatchOrSingle([pNum]);
        perPageTimings.set(pNum, single.elapsedMs);
      }
    }

    const perPageScores: Phase3PageScore[] = input.pageNumbers.map((pNum) => {
      const pageObj = batch.projectOcrResult!.pages.find((p) => p.pageIndex === pNum - 1);
      expect(pageObj).toBeTruthy();
      const sortedBlocks = sorterMod.sortOcrBlocksInReadingOrder(pageObj!.blocks ?? [], {
        geometryProvenance: pageObj!.geometryProvenance,
        viewportTransform: pageObj!.viewportTransform,
        orientationDeg: pageObj!.orientationDeg,
      });
      return phase3OrderAndScorePage(
        pageObj!,
        sortedBlocks,
        input.excerpts[String(pNum)]!,
        perPageTimings.get(pNum) ?? null,
      );
    });

    const totalRefChars = perPageScores.reduce((s, r) => s + r.refChars, 0);
    const totalCharEdits = perPageScores.reduce((s, r) => s + r.charEdits, 0);
    const totalRefWords = perPageScores.reduce((s, r) => s + r.refWords, 0);
    const totalWordEdits = perPageScores.reduce((s, r) => s + r.wordEdits, 0);
    const mathHits = perPageScores.reduce((s, r) => s + r.mathHits, 0);
    const mathTotal = perPageScores.reduce((s, r) => s + r.mathTotal, 0);
    const timingsSorted = [...perPageTimings.values()].sort((a, b) => a - b);
    const medianRecognitionMs =
      timingsSorted.length === 0
        ? batch.elapsedMs / Math.max(1, input.pageNumbers.length)
        : timingsSorted.length % 2 === 1
          ? timingsSorted[Math.floor(timingsSorted.length / 2)]!
          : (timingsSorted[timingsSorted.length / 2 - 1]! + timingsSorted[timingsSorted.length / 2]!) / 2;

    return {
      id: input.spec.id,
      label: input.spec.label,
      rasterScale: input.spec.rasterScale,
      preprocessingMode: input.spec.preprocessingMode,
      pagesRequested: [...input.pageNumbers],
      batchElapsedMs: batch.elapsedMs,
      medianRecognitionMs: Number(medianRecognitionMs.toFixed(2)),
      peakLiveRasterPages: batch.peakLiveRasterPages,
      peakLiveRasterBytes: batch.peakLiveRasterBytes,
      workerErrorsCount: batch.workerErrorsCount,
      pageErrorsCount: batch.pageErrorsCount,
      geometryAllValid: perPageScores.every((p) => p.geometryValid),
      everyExcerptUsable: perPageScores.every((p) => p.usableText),
      aggregateCer: Number((totalCharEdits / Math.max(1, totalRefChars)).toFixed(4)),
      aggregateWer: Number((totalWordEdits / Math.max(1, totalRefWords)).toFixed(4)),
      meanCer: Number((perPageScores.reduce((s, p) => s + p.cer, 0) / perPageScores.length).toFixed(4)),
      meanWer: Number((perPageScores.reduce((s, p) => s + p.wer, 0) / perPageScores.length).toFixed(4)),
      mathHits,
      mathTotal,
      perPage: perPageScores,
    };
  } finally {
    await viteServer.close();
  }
}

test('Phase 3 controlled calibration [1, 2, 4, 9] and held-out [18, 26, 40] experiment', async ({
  browser,
  browserName,
}) => {
  test.skip(
    !PRIVATE_PDF_PATH
      || process.env.OCR_OWNER_SUITE !== 'phase3-experiment',
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=phase3-experiment to run the Phase 3 controlled comparison.',
  );
  test.setTimeout(30 * 60_000);

  const source = await readVerifiedSourcePdf();
  const pkgVersions = await readPackageVersions();
  const witness = JSON.parse(
    await fs.readFile(path.join(PRIVATE_OUTPUT_DIR!, 'phase0-witness-and-scoring.json'), 'utf8'),
  ) as Phase3WitnessConfig;
  const outDir = path.join(PRIVATE_OUTPUT_DIR!, 'phase3-preprocessing');
  await fs.mkdir(outDir, { recursive: true });

  const candidates: Phase3OcrCandidateSpec[] = [
    { id: 'baseline-2.5x-contrast', label: 'Balanced Baseline (2.5x contrast)', rasterScale: 2.5, preprocessingMode: 'contrast' },
    { id: 'cand-4.1667x-none', label: '4.1667x None', rasterScale: 4.1667, preprocessingMode: 'none' },
    { id: 'cand-4.1667x-contrast', label: '4.1667x Contrast', rasterScale: 4.1667, preprocessingMode: 'contrast' },
    { id: 'cand-4.1667x-sauvola', label: '4.1667x Sauvola', rasterScale: 4.1667, preprocessingMode: 'sauvola' },
    { id: 'cand-4.1667x-unsharp-sauvola', label: '4.1667x Unsharp + Sauvola', rasterScale: 4.1667, preprocessingMode: 'unsharp-sauvola' },
  ];

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const calibrationResults: Phase3CandidateOutcome[] = [];

  try {
    for (const spec of candidates) {
      const outcome = await runPhase3ControlledTrial({
        context: ctx,
        source,
        spec,
        pageNumbers: [1, 2, 4, 9],
        excerpts: witness.phase3ProseExcerpts,
        outDir,
        phaseLabel: 'calib',
        measureSinglePageTimings: true,
      });
      expect(outcome.pageErrorsCount).toBe(0);
      expect(outcome.geometryAllValid).toBe(true);
      calibrationResults.push(outcome);
    }

    // Choose calibration winner by lowest aggregate CER, then aggregate WER, then median recognition time
    const challengers = calibrationResults.filter((c) => c.id !== 'baseline-2.5x-contrast');
    const ranked = [...challengers].sort(
      (a, b) =>
        (a.aggregateCer - b.aggregateCer)
        || (a.aggregateWer - b.aggregateWer)
        || (a.medianRecognitionMs - b.medianRecognitionMs),
    );
    const calibrationWinnerSpec = candidates.find((c) => c.id === ranked[0]!.id)!;
    const calibrationWinnerOutcome = ranked[0]!;
    const calibrationBaselineOutcome = calibrationResults.find((c) => c.id === 'baseline-2.5x-contrast')!;

    // Single held-out comparison on pages [18, 26, 40]
    const heldOutBaseline = await runPhase3ControlledTrial({
      context: ctx,
      source,
      spec: candidates[0]!,
      pageNumbers: [18, 26, 40],
      excerpts: witness.phase3ProseExcerpts,
      outDir,
      phaseLabel: 'heldout',
      measureSinglePageTimings: false,
    });
    const heldOutWinner = await runPhase3ControlledTrial({
      context: ctx,
      source,
      spec: calibrationWinnerSpec,
      pageNumbers: [18, 26, 40],
      excerpts: witness.phase3ProseExcerpts,
      outDir,
      phaseLabel: 'heldout',
      measureSinglePageTimings: false,
    });

    const promoteBookScan =
      heldOutWinner.aggregateCer < heldOutBaseline.aggregateCer
      && heldOutWinner.aggregateWer <= heldOutBaseline.aggregateWer
      && heldOutWinner.everyExcerptUsable;

    const experimentReport = {
      schema: 'pdfhub-ocr-phase3-experiment-v1',
      sourceSha256: source.sha256,
      browserName,
      browserVersion: browser.version(),
      pkgVersions,
      fixedSettings: {
        engineId: 'tesseract-js',
        profileId: 'clean-scan',
        languageHints: ['eng'],
        domainLexicon: 'general',
        multiPass: false,
        pipelineMode: 'worker-ocr',
        segmentation: 'automatic-psm-3',
      },
      calibrationPages: [1, 2, 4, 9],
      calibrationResults,
      calibrationBaselineId: calibrationBaselineOutcome.id,
      calibrationWinnerId: calibrationWinnerOutcome.id,
      heldOutPages: [18, 26, 40],
      heldOutBaseline,
      heldOutWinner,
      promotionGatePassed: promoteBookScan,
      promotionDecision: promoteBookScan ? 'PROMOTE_BOOK_SCAN_PRESET' : 'RETAIN_EXISTING_PRESETS',
    };

    await fs.writeFile(
      path.join(outDir, 'phase3-experiment-summary.json'),
      JSON.stringify(experimentReport, null, 2),
      'utf8',
    );
    process.stdout.write(`OCR_PHASE3_EXPERIMENT_SUMMARY ${JSON.stringify(experimentReport)}\n`);
  } finally {
    await ctx.close();
  }
});

test('Phase 3 gate: verifies retained presets, preprocessing options, and worker-raster vs main-raster parity in compiled Chromium', async ({
  page,
}) => {
  test.skip(
    !PRIVATE_PDF_PATH
      || (process.env.OCR_OWNER_SUITE !== 'phase3' && process.env.OCR_OWNER_SUITE !== 'all'),
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=phase3 to verify Phase 3 browser gates.',
  );
  test.setTimeout(180_000);

  const experimentPath = path.join(
    PRIVATE_OUTPUT_DIR!,
    'phase3-preprocessing',
    'phase3-experiment-summary.json',
  );
  const experiment = JSON.parse(await fs.readFile(experimentPath, 'utf8')) as {
    sourceSha256: string;
    calibrationBaselineId: string;
    calibrationWinnerId: string;
    promotionGatePassed: boolean;
    promotionDecision: string;
    calibrationResults: Array<{
      id: string;
      geometryAllValid: boolean;
      everyExcerptUsable: boolean;
      aggregateCer: number;
      aggregateWer: number;
      medianRecognitionMs: number;
    }>;
    heldOutBaseline: { aggregateCer: number; aggregateWer: number; everyExcerptUsable: boolean };
    heldOutWinner: { aggregateCer: number; aggregateWer: number; everyExcerptUsable: boolean };
  };
  const source = await readVerifiedSourcePdf();
  const witness = JSON.parse(await fs.readFile(path.join(PRIVATE_OUTPUT_DIR!, 'phase0-witness-and-scoring.json'), 'utf8')) as {
    sourceSha256?: string;
    goldSha256?: string;
  };
  expect(experiment.sourceSha256).toBe(source.sha256);
  if (witness.goldSha256) {
    expect(witness.sourceSha256?.toLowerCase()).toBe(source.sha256.toLowerCase());
    expect(experiment.calibrationResults.every((result) => result.geometryAllValid)).toBe(true);
    const winner = experiment.calibrationResults.filter(({ id }) => id !== experiment.calibrationBaselineId)
      .sort((a, b) => a.aggregateCer - b.aggregateCer || a.aggregateWer - b.aggregateWer || a.medianRecognitionMs - b.medianRecognitionMs)[0];
    expect(experiment.calibrationWinnerId).toBe(winner?.id);
    const canPromote = experiment.heldOutWinner.aggregateCer < experiment.heldOutBaseline.aggregateCer
      && experiment.heldOutWinner.aggregateWer <= experiment.heldOutBaseline.aggregateWer
      && experiment.heldOutWinner.everyExcerptUsable;
    expect(experiment.promotionGatePassed).toBe(canPromote);
    expect(experiment.promotionDecision).toBe(canPromote ? 'PROMOTE_BOOK_SCAN_PRESET' : 'RETAIN_EXISTING_PRESETS');
  } else {
    expect(experiment.calibrationWinnerId).toBe('cand-4.1667x-sauvola');
    expect(experiment.promotionGatePassed).toBe(false);
    expect(experiment.promotionDecision).toBe('RETAIN_EXISTING_PRESETS');
    expect(experiment.heldOutWinner.aggregateWer).toBeGreaterThan(experiment.heldOutBaseline.aggregateWer);
    expect(experiment.calibrationResults.every((result) => result.geometryAllValid && result.everyExcerptUsable)).toBe(true);
  }

  async function runPage1WithMode(pipelineMode: 'worker-ocr' | 'worker-raster-worker-ocr') {
    await stubNativeFilePickers(page);
    await page.goto('./');

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 20_000 }),
      page.getByRole('button', { name: 'Browse Files' }).click(),
    ]);
    await chooser.setFiles({
      name: source.fileName,
      mimeType: 'application/pdf',
      buffer: source.bytes,
    });
    await expect(page.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 60_000 });

    await clickThumbnailByPageNumber(page, 1);
    await page.getByRole('button', { name: 'OCR', exact: true }).click();
    const advanced = page.getByTestId('ocr-run-advanced-settings');
    if ((await advanced.getAttribute('open')) === null) {
      await advanced.locator('summary').click();
    }

    if (pipelineMode === 'worker-ocr') {
      // Verify retained presets (no unqualified book-scan shipped) and all 4 preprocessing options present
      const presetValues = await page.getByTestId('ocr-execution-preset').locator('option').evaluateAll(
        (opts) => opts.map((o) => (o as HTMLOptionElement).value),
      );
      expect(presetValues).toEqual(['fast', 'balanced', 'accurate', 'high', 'ten-page-batch']);
      expect(presetValues).not.toContain('book-scan');

      const prepValues = await page.getByTestId('ocr-execution-preprocessing').locator('option').evaluateAll(
        (opts) => opts.map((o) => (o as HTMLOptionElement).value),
      );
      expect(prepValues).toEqual(['unsharp-sauvola', 'sauvola', 'contrast', 'none']);
    }

    const currentLabel = page.getByTestId('ocr-page-scope').locator('label', { hasText: 'Current' });
    await currentLabel.click();
    await page.getByTestId('ocr-engine-select').selectOption('tesseract-js');
    await page.getByTestId('ocr-execution-scale').fill('4.1667');
    await page.getByTestId('ocr-execution-preprocessing').selectOption('unsharp-sauvola');
    await page.getByTestId('ocr-pipeline-mode-select').selectOption(pipelineMode);

    await page.getByTestId('run-ocr-button').click();
    await expect(page.getByTestId('ocr-run-status').filter({ hasText: 'OCR complete.' })).toBeVisible({
      timeout: 90_000,
    });
    const peakBytes = Number(await page.getByTestId('ocr-panel').getAttribute('data-peak-live-raster-bytes'));
    const ast = JSON.parse((await downloadExportText(page, 'ocr-export-tab-json'))!) as {
      pages: Array<{ width: number; height: number; viewportTransform?: number[]; blocks: Array<{ text: string; bbox: unknown }> }>;
    };
    return { peakBytes, ast };
  }

  // Verify live worker-raster vs main-raster parity on Page 1 with 4.1667x unsharp-sauvola
  const { peakBytes: mainPeakBytes, ast: mainAst } = await runPage1WithMode('worker-ocr');
  const { peakBytes: workerPeakBytes, ast: workerAst } = await runPage1WithMode('worker-raster-worker-ocr');
  await fs.writeFile(path.join(PRIVATE_OUTPUT_DIR!, 'phase3-preprocessing', 'raster-path-parity.json'), JSON.stringify({
    sourceSha256: source.sha256, mainPeakBytes, workerPeakBytes, mainAst, workerAst,
  }, null, 2), 'utf8');

  expect(mainPeakBytes).toBeGreaterThan(0);
  expect(workerPeakBytes).toBeGreaterThan(0);
  expect(workerAst.pages[0]?.viewportTransform).toEqual(mainAst.pages[0]?.viewportTransform);
  expect(workerAst.pages[0]?.width).toBe(mainAst.pages[0]?.width);
  expect(workerAst.pages[0]?.height).toBe(mainAst.pages[0]?.height);
  expect(workerAst.pages[0]?.blocks.length).toBeGreaterThan(0);
  expect(workerAst.pages[0]?.blocks.length).toBe(mainAst.pages[0]?.blocks.length);
});

function phase4CountMissingSourceTokens(
  sourceBlocks: Array<{ text?: string }>,
  projectedMarkdown: string,
): number {
  const toWords = (value: string) => phase2NormalizeText(value).split(' ').filter(Boolean);
  const mdCounts = new Map<string, number>();
  for (const token of toWords(projectedMarkdown)) {
    mdCounts.set(token, (mdCounts.get(token) ?? 0) + 1);
  }
  const required = new Map<string, number>();
  for (const block of sourceBlocks) {
    for (const token of toWords(block.text ?? '')) {
      required.set(token, (required.get(token) ?? 0) + 1);
    }
  }
  let missingCount = 0;
  for (const [token, count] of required) {
    const have = mdCounts.get(token) ?? 0;
    if (have < count) {
      missingCount += count - have;
    }
  }
  return missingCount;
}

test('Phase 4 gate (1/2): scores fixed 45p real OCR result through structured Markdown projection with zero dropped prose', async () => {
  test.skip(
    !PRIVATE_PDF_PATH
      || !PRIVATE_OUTPUT_DIR
      || (process.env.OCR_OWNER_SUITE !== 'phase4' && process.env.OCR_OWNER_SUITE !== 'all'),
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=phase4 to execute Phase 4 owner gates.',
  );
  test.setTimeout(180_000);

  const savedPath = path.join(
    PRIVATE_OUTPUT_DIR!,
    'phase2-reading-order',
    'phase2-balanced-fresh-1.project-ocr-result.json',
  );
  const witnessPath = path.join(PRIVATE_OUTPUT_DIR!, 'phase0-witness-and-scoring.json');

  const savedEnvelope = JSON.parse(await fs.readFile(savedPath, 'utf8')) as {
    result?: {
      documentFingerprint: string;
      pages: Array<{
        pageIndex: number;
        pageNumber: number;
        blocks: Array<{ id: string; type: string; text?: string }>;
      }>;
    };
  };
  const savedResult = savedEnvelope.result ?? (savedEnvelope as unknown as {
    documentFingerprint: string;
    pages: Array<{
      pageIndex: number;
      pageNumber: number;
      blocks: Array<{ id: string; type: string; text?: string }>;
    }>;
  });
  const witness = JSON.parse(await fs.readFile(witnessPath, 'utf8')) as Phase2WitnessDoc & {
    referenceWitnessSet: [
      { physicalPageNumber: number; anchorsInSourceOrder: Phase2WitnessAnchor[] },
      { physicalPageNumber: number; derivationSequence: Phase2DerivationStep[] },
      { physicalPageNumber: number; regions?: Array<{ id?: string; expectedText?: string; label?: string }> },
    ];
  };

  const { createServer } = await import('vite');
  const viteServer = await createServer({
    root: path.resolve(process.cwd()),
    server: { middlewareMode: true },
    appType: 'custom',
  });

  try {
    const projectionMod = (await viteServer.ssrLoadModule('/src/core/ocr/export/ocrMarkdownProjection.ts')) as {
      projectOcrToMarkdownDocument: (doc: typeof savedResult) => {
        markdown: string;
        cropCandidates: Array<{ id: string; kind: string; pageNumber: number; sourceBlockIds: string[] }>;
        stats: {
          pageCount: number;
          headings: number;
          paragraphs: number;
          lists: number;
          captions: number;
          tables: number;
          reviewMarkers: number;
          confirmedEquations: number;
          cropCandidates: number;
        };
        pages: Array<{
          pageIndex: number;
          pageNumber: number;
          markdown: string;
          blocks: Array<{ id: string; kind: string; rawText: string; markdown: string }>;
          cropCandidates: Array<{ id: string; kind: string; pageNumber: number; sourceBlockIds: string[] }>;
          stats: {
            headings: number;
            paragraphs: number;
            lists: number;
            captions: number;
            tables: number;
            reviewMarkers: number;
          };
        }>;
      };
    };

    const t0 = performance.now();
    const projected = projectionMod.projectOcrToMarkdownDocument(savedResult);
    const exportElapsedMs = Number((performance.now() - t0).toFixed(2));
    const outputBytes = Buffer.byteLength(projected.markdown, 'utf8');

    expect(projected.pages).toHaveLength(45);
    expect(/(?<!\\)\$\$/.test(projected.markdown)).toBe(false);

    // Reconcile EVERY source token across all 45 pages (0 dropped source prose!)
    const pagesWithMissingTokens = savedResult.pages
      .map((srcPage) => {
        const pProj = projected.pages.find((p) => p.pageIndex === srcPage.pageIndex);
        return {
          pageNumber: srcPage.pageNumber,
          missingCount: phase4CountMissingSourceTokens(srcPage.blocks ?? [], pProj?.markdown ?? ''),
        };
      })
      .filter((x) => x.missingCount > 0);
    expect(pagesWithMissingTokens).toEqual([]);

    // Witness Page 1: title, Introduction, and Newton heading distinct as Markdown headings + 10/10 ordered pairs
    const p1Proj = projected.pages.find((p) => p.pageNumber === 1)!;
    const p1Score = phase2ScorePage1Anchors(
      p1Proj.markdown,
      witness.referenceWitnessSet[0].anchorsInSourceOrder,
    );
    expect(p1Score.allMatched).toBe(true);
    expect(p1Score.orderedPairs).toBe(10);
    expect(p1Proj.stats.headings).toBeGreaterThanOrEqual(3);

    // Witness Page 4: derivation sequence preserved cleanly
    const p4Proj = projected.pages.find((p) => p.pageNumber === 4)!;
    const p4Score = phase2ScorePage4Derivation(
      p4Proj.markdown,
      witness.referenceWitnessSet[1].derivationSequence,
    );
    expect(p4Score.strictlyIncreasing).toBe(true);

    // Witness Page 22: Kepler row laws preserved in context and identifiable for crop review
    const p22Proj = projected.pages.find((p) => p.pageNumber === 22)!;
    const p22Norm = phase2NormalizeText(p22Proj.markdown);
    expect(p22Proj.cropCandidates.some((c) => c.kind === 'complex-table')).toBe(true);
    expect(p22Proj.cropCandidates.some((c) => c.kind === 'equation')).toBe(true);
    expect(p22Proj.markdown).toContain('Complex table crop review needed (Page 22');
    expect(p22Norm).toContain('harmonic law');
    expect(p22Norm).toContain('conservation');

    const outDir = path.join(PRIVATE_OUTPUT_DIR!, 'phase4-markdown');
    await fs.mkdir(outDir, { recursive: true });
    await fs.writeFile(path.join(outDir, 'phase4-replay.md'), projected.markdown, 'utf8');

    const summary = {
      schema: 'pdfhub-ocr-phase4-replay-v1',
      exportElapsedMs,
      outputBytes,
      stats: projected.stats,
      pagesWithMissingTokensCount: pagesWithMissingTokens.length,
      page1Score: {
        allMatched: p1Score.allMatched,
        orderedPairs: p1Score.orderedPairs,
        headingsCount: p1Proj.stats.headings,
      },
      page4DerivationStrictlyIncreasing: p4Score.strictlyIncreasing,
      page22KeplerCropCandidatesCount: p22Proj.cropCandidates.length,
      page22KeplerComplexTableIdentified: p22Proj.cropCandidates.some((c) => c.kind === 'complex-table'),
      hasUnescapedLatexDelimiter: /(?<!\\)\$\$/.test(projected.markdown),
    };
    await fs.writeFile(
      path.join(outDir, 'phase4-replay-summary.json'),
      JSON.stringify(summary, null, 2),
      'utf8',
    );
    process.stdout.write(`OCR_PHASE4_REPLAY_SUMMARY ${JSON.stringify(summary)}\n`);
  } finally {
    await viteServer.close();
  }
});

test('Phase 4 gate (2/2): fresh compiled-browser 45p Balanced Markdown download verifies structured Markdown end-to-end', async ({
  browser,
  browserName,
}) => {
  test.skip(
    !PRIVATE_PDF_PATH
      || !PRIVATE_OUTPUT_DIR
      || (process.env.OCR_OWNER_SUITE !== 'phase4' && process.env.OCR_OWNER_SUITE !== 'all'),
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=phase4 to execute Phase 4 owner gates.',
  );
  test.setTimeout(30 * 60_000);

  const source = await readVerifiedSourcePdf();
  const pkgVersions = await readPackageVersions();
  const witnessRaw = await fs.readFile(
    path.join(PRIVATE_OUTPUT_DIR!, 'phase0-witness-and-scoring.json'),
    'utf8',
  );
  const witness = JSON.parse(witnessRaw) as Phase2WitnessDoc;

  const outDir = path.join(PRIVATE_OUTPUT_DIR!, 'phase4-markdown');
  await fs.mkdir(outDir, { recursive: true });

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let outcome: OwnerRunOutcome;
  try {
    outcome = await runSingleOwnerOcrTrial({
      context: ctx,
      browserName,
      browserVersion: browser.version(),
      pkgVersions,
      source,
      preset: 'balanced',
      phase: 'measured',
      cacheState: 'cold',
      label: 'phase4-balanced-fresh-1',
      outDir,
      maxWaitMs: 600_000,
    });
  } finally {
    await ctx.close();
  }

  expect(outcome.terminalState).toBe('completed');
  expect(outcome.uniquePageCount).toBe(45);
  expect(outcome.pageErrors).toEqual([]);
  const fatalWorkerErrors = outcome.workerErrors.filter((msg) =>
    /uncaught|unhandled|fatal|abort|typeerror|referenceerror/i.test(msg),
  );
  expect(fatalWorkerErrors).toEqual([]);
  expect(outcome.downloadButtonLabel).toBe('Download Markdown');
  expect(outcome.markdownSavedPath).toBeTruthy();

  const freshMd = await fs.readFile(outcome.markdownSavedPath!, 'utf8');
  for (let pn = 1; pn <= 45; pn += 1) {
    expect(freshMd).toContain(`## Page ${pn}`);
  }
  expect(/(?<!\\)\$\$/.test(freshMd)).toBe(false);

  const page1Body = phase2ExtractPageBody(freshMd, 1);
  const page1Headings = (page1Body.match(/^###\s+/gm) ?? []).length;
  expect(page1Headings).toBeGreaterThanOrEqual(3);
  const p1Score = phase2ScorePage1Anchors(
    page1Body,
    witness.referenceWitnessSet[0].anchorsInSourceOrder,
  );
  expect(p1Score.allMatched).toBe(true);
  expect(p1Score.orderedPairs).toBe(10);

  const p4Score = phase2ScorePage4Derivation(
    phase2ExtractPageBody(freshMd, 4),
    witness.referenceWitnessSet[1].derivationSequence,
  );
  expect(p4Score.strictlyIncreasing).toBe(true);

  const page22Body = phase2ExtractPageBody(freshMd, 22);
  const page22Norm = phase2NormalizeText(page22Body);
  expect(page22Body).toContain('Complex table crop review needed (Page 22');
  expect(page22Body).toContain('Equation review needed (Page 22');
  expect(page22Norm).toContain('harmonic law');
  expect(page22Norm).toContain('conservation');

  const freshProjRaw = JSON.parse(await fs.readFile(outcome.projectResultSavedPath!, 'utf8')) as {
    result?: { pages: Array<{ pageNumber: number; blocks: Array<{ text?: string }> }> };
    pages?: Array<{ pageNumber: number; blocks: Array<{ text?: string }> }>;
  };
  const freshProjPages = freshProjRaw.result?.pages ?? freshProjRaw.pages ?? [];
  const freshMissingPages = freshProjPages
    .map((p) => ({
      pageNumber: p.pageNumber,
      missingCount: phase4CountMissingSourceTokens(p.blocks ?? [], phase2ExtractPageBody(freshMd, p.pageNumber)),
    }))
    .filter((x) => x.missingCount > 0);
  expect(freshMissingPages).toEqual([]);

  const summary = {
    schema: 'pdfhub-ocr-phase4-browser-v1',
    sourceSha256: source.sha256,
    browserName,
    browserVersion: browser.version(),
    pkgVersions,
    terminalState: outcome.terminalState,
    uniquePageCount: outcome.uniquePageCount,
    elapsed45PagesMs: outcome.elapsedMs,
    outputBytes: Buffer.byteLength(freshMd, 'utf8'),
    peakLiveRasterPages: outcome.peakLiveRasterPages,
    peakLiveRasterBytes: outcome.peakLiveRasterBytes,
    page1HeadingsCount: page1Headings,
    page1OrderedPairs: p1Score.orderedPairs,
    page4StrictlyIncreasing: p4Score.strictlyIncreasing,
    page22KeplerMarkerPresent: true,
    freshMissingPagesCount: freshMissingPages.length,
    workerErrorsCount: outcome.workerErrors.length,
    pageErrorsCount: outcome.pageErrors.length,
  };
  await fs.writeFile(
    path.join(outDir, 'phase4-browser-summary.json'),
    JSON.stringify(summary, null, 2),
    'utf8',
  );
  process.stdout.write(`OCR_PHASE4_BROWSER_SUMMARY ${JSON.stringify(summary)}\n`);
});

async function readOwnerDownloadBuffer(download: import('@playwright/test').Download): Promise<Buffer> {
  const stream = await download.createReadStream();
  if (!stream) {
    throw new Error('Download stream unavailable');
  }
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  await download.delete();
  return Buffer.concat(chunks);
}

async function drawOwnerWitnessOcrArea(input: {
  page: Page;
  pageNumber: number;
  normRect: { x: number; y: number; width: number; height: number };
  markButtonTestId:
    | 'ocr-document-region-mark-equation'
    | 'ocr-document-region-mark-figure'
    | 'ocr-document-region-mark-complex-table';
}) {
  const { page, pageNumber, normRect, markButtonTestId } = input;
  if (pageNumber > 1) {
    const pageInput = page.locator('input[inputmode="numeric"][aria-label^="Page "]').first();
    await pageInput.fill(String(pageNumber));
    await pageInput.press('Enter');
    await page.waitForFunction(
      (target) => {
        const surface = document.querySelector(`[data-page="${target}"]`);
        const canvas = surface?.querySelector('canvas');
        return Boolean(canvas && (canvas.width > 200 || canvas.height > 200));
      },
      pageNumber,
      { timeout: 60_000 },
    );
  }

  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /OCR Area/ }).click();

  const capture = page.locator(`[data-page="${pageNumber}"]`).getByTestId('writer-overlay-capture');
  await expect(capture).toBeVisible({ timeout: 20_000 });
  await capture.scrollIntoViewIfNeeded();
  const box = await capture.boundingBox();
  if (!box) {
    throw new Error(`Missing overlay capture bounding box for page ${pageNumber}`);
  }

  const startX = box.x + box.width * normRect.x;
  const startY = box.y + box.height * normRect.y;
  const endX = startX + box.width * normRect.width;
  const endY = startY + box.height * normRect.height;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 10 });
  await page.mouse.up();

  const picker = page.getByTestId('ocr-document-region-mode-picker');
  await expect(picker).toBeVisible({ timeout: 10_000 });
  await picker.getByTestId(markButtonTestId).click();
}

test('Phase 5 gate: compiled-browser 45-page real-scan Equation/Figure/Complex-table review and Markdown ZIP benchmark', async ({
  browser,
  browserName,
}) => {
  test.skip(
    !PRIVATE_PDF_PATH
      || !PRIVATE_OUTPUT_DIR
      || (process.env.OCR_OWNER_SUITE !== 'phase5' && process.env.OCR_OWNER_SUITE !== 'all'),
    'Set WP01_PRIVATE_PDF_PATH and OCR_OWNER_SUITE=phase5 to execute Phase 5 owner gates.',
  );
  test.setTimeout(15 * 60_000);

  const source = await readVerifiedSourcePdf();
  const pkgVersions = await readPackageVersions();
  const witnessRaw = await fs.readFile(
    path.join(PRIVATE_OUTPUT_DIR!, 'phase0-witness-and-scoring.json'),
    'utf8',
  );
  const witness = JSON.parse(witnessRaw) as Phase2WitnessDoc & {
    referenceWitnessSet: [
      {
        physicalPageNumber: number;
        anchorsInSourceOrder: Phase2WitnessAnchor[];
        separateMathWitnesses: Array<{
          id: string;
          expectedLatex: string;
          normTopOrigin: { x: number; y: number; width: number; height: number };
        }>;
      },
      { physicalPageNumber: number; derivationSequence: Phase2DerivationStep[] },
      {
        physicalPageNumber: number;
        regions: Array<{
          id: string;
          normTopOrigin: { x: number; y: number; width: number; height: number };
        }>;
      },
      unknown,
      unknown,
      {
        physicalPageNumber: number;
        grids: {
          archives: {
            normTopOrigin: { x: number; y: number; width: number; height: number };
            verifiedPrintedAnswers: Record<string, string>;
          };
        };
      },
    ];
  };

  const savedOcrPath = path.join(
    PRIVATE_OUTPUT_DIR!,
    'phase4-markdown',
    'phase4-balanced-fresh-1.project-ocr-result.json',
  );
  const savedEnvelope = JSON.parse(await fs.readFile(savedOcrPath, 'utf8')) as {
    manifest: Record<string, unknown>;
    result: {
      documentFingerprint: string;
      pages: Array<{ pageIndex: number; pageNumber: number }>;
    };
  };

  const outDir = path.join(PRIVATE_OUTPUT_DIR!, 'phase5-markdown');
  const preAssetsDir = path.join(outDir, 'pre-review-assets');
  const postAssetsDir = path.join(outDir, 'post-review-assets');
  await fs.mkdir(preAssetsDir, { recursive: true });
  await fs.mkdir(postAssetsDir, { recursive: true });

  // 1) Obtain a genuine 45-page baseline .pdfhub.zip from compiled UI & inject real 45p Balanced OCR payload
  const seedCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let hydrated45pZipBuf: Buffer;
  try {
    const seedPage = await seedCtx.newPage();
    await stubNativeFilePickers(seedPage);
    await seedPage.goto('./');
    const [chooser] = await Promise.all([
      seedPage.waitForEvent('filechooser', { timeout: 20_000 }),
      seedPage.getByRole('button', { name: 'Browse Files' }).click(),
    ]);
    await chooser.setFiles({
      name: source.fileName,
      mimeType: 'application/pdf',
      buffer: source.bytes,
    });
    await expect(seedPage.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 60_000 });
    await seedPage.getByRole('tab', { name: 'Write' }).click();
    const [seedProjDl] = await Promise.all([
      seedPage.waitForEvent('download', { timeout: 45_000 }),
      seedPage.getByRole('button', { name: 'Save Project' }).click({ timeout: 10_000 }),
    ]);
    const seedRawBuf = await readOwnerDownloadBuffer(seedProjDl);
    const baseZip = await JSZip.loadAsync(seedRawBuf);
    const mainManifestRaw = await baseZip.file('manifest.json')?.async('string');
    if (!mainManifestRaw) {
      throw new Error(`Base project ZIP missing manifest.json; files=${JSON.stringify(Object.keys(baseZip.files))}`);
    }
    const mainManifest = JSON.parse(mainManifestRaw) as {
      documentFingerprint?: string;
      files: Record<string, string>;
      counts: Record<string, number>;
      source?: {
        hasOriginalPdf?: boolean;
        originalPdfSha256?: string;
        originalPdfStorage?: { kind: string; byteLength: number };
      };
    };
    const isHostPdfPrefix = Boolean(mainManifest.source?.originalPdfStorage?.kind === 'host-pdf-prefix');
    if (isHostPdfPrefix && !baseZip.file('original.pdf')) {
      // Convert embedded host-pdf-prefix project into explicit standalone .pdfhub.zip with original.pdf
      baseZip.file('original.pdf', source.bytes);
      mainManifest.files.originalPdf = 'original.pdf';
      if (mainManifest.source) {
        delete mainManifest.source.originalPdfStorage;
        mainManifest.source.hasOriginalPdf = true;
      }
    }
    mainManifest.files.ocrManifest = 'ocr/manifest.json';
    mainManifest.counts.ocrPages = savedEnvelope.result.pages.length;
    mainManifest.counts.ocrCorrections = 0;
    mainManifest.counts.ocrRegions = 0;
    mainManifest.counts.ocrWriterInsertionCandidates = 0;
    baseZip.file('manifest.json', JSON.stringify(mainManifest, null, 2));
    baseZip.file('ocr/manifest.json', JSON.stringify(savedEnvelope.manifest, null, 2));
    baseZip.file('ocr/result.json', JSON.stringify(savedEnvelope.result, null, 2));
    baseZip.file('ocr/corrections.json', '[]');
    baseZip.file('ocr/regions.json', '[]');
    baseZip.file('ocr/writer-insertion-queue.json', JSON.stringify({ candidates: [] }, null, 2));
    process.stdout.write(`SEED_ZIP_INFO ${JSON.stringify({ filename: seedProjDl.suggestedFilename(), isHostPdfPrefix, keys: Object.keys(baseZip.files), hasOriginalPdf: Boolean(baseZip.file('original.pdf')), fp: mainManifest.documentFingerprint })}\n`);
    hydrated45pZipBuf = Buffer.from(
      await baseZip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 3 } }),
    );
  } finally {
    await seedCtx.close();
  }

  // 2) Live compiled-browser interactive review, ZIP + standalone MD export, and reopen check
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const pageErrors: string[] = [];
  let savedRoundtripZipBuf: Buffer;

  let preReviewZipSizeBytes = 0;
  let preReviewCropCount = 0;
  let preReviewPeakLiveCrops = 0;
  let postReviewZipSizeBytes = 0;
  let postReviewCropCount = 0;
  let postReviewPeakLiveCrops = 0;
  let postReviewExportMs = 0;

  try {
    const page = await ctx.newPage();
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await stubNativeFilePickers(page);
    await page.goto('./');

    await page.getByRole('tab', { name: 'Write' }).click();
    await page.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name: 'gravitation-phase4-hydrated.pdfhub.zip',
      mimeType: 'application/zip',
      buffer: hydrated45pZipBuf,
    });
    await expect(page.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 25_000 }).catch(async (err) => {
      const alerts = await page.getByRole('alert').allTextContents();
      const status = await page.getByTestId('status-bar').allTextContents();
      const sessionSaveState = await page.evaluate(() => {
        const w = window as unknown as { __pdfHubStores?: unknown };
        return {
          hasHook: Boolean(w.__pdfHubStores),
          bodySnippet: document.body.innerText.slice(0, 600),
        };
      });
      throw new Error(`Hydrated ZIP import failed: ${String(err)}; alerts=${JSON.stringify(alerts)}; status=${JSON.stringify(status)}; pageErrors=${JSON.stringify(pageErrors)}; info=${JSON.stringify(sessionSaveState)}`);
    });
    await page.getByRole('button', { name: 'OCR', exact: true }).click();
    await expect(page.getByTestId('ocr-export-coverage-count')).toContainText('45/45 page(s)', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('ocr-export-download-btn')).toBeEnabled();
    await expect(page.getByTestId('ocr-export-download-zip-btn')).toBeEnabled();

    // Mark real witness regions across Pages 1, 22, and 45 via UI OCR Area drags
    const p1Force = witness.referenceWitnessSet[0].separateMathWitnesses.find(
      (m) => m.id === 'p1-math-force-law',
    )!;
    const p1Const = witness.referenceWitnessSet[0].separateMathWitnesses.find(
      (m) => m.id === 'p1-math-gravitational-constant',
    )!;
    const p22Orbit = witness.referenceWitnessSet[2].regions.find(
      (r) => r.id === 'p22-orbit-diagram',
    )!;
    const p45Archives = witness.referenceWitnessSet[5].grids.archives;

    await drawOwnerWitnessOcrArea({
      page,
      pageNumber: 1,
      normRect: p1Force.normTopOrigin,
      markButtonTestId: 'ocr-document-region-mark-equation',
    });
    await drawOwnerWitnessOcrArea({
      page,
      pageNumber: 1,
      normRect: p1Const.normTopOrigin,
      markButtonTestId: 'ocr-document-region-mark-equation',
    });
    await drawOwnerWitnessOcrArea({
      page,
      pageNumber: 22,
      normRect: p22Orbit.normTopOrigin,
      markButtonTestId: 'ocr-document-region-mark-figure',
    });
    await drawOwnerWitnessOcrArea({
      page,
      pageNumber: 45,
      normRect: p45Archives.normTopOrigin,
      markButtonTestId: 'ocr-document-region-mark-complex-table',
    });

    await page.getByRole('button', { name: 'OCR', exact: true }).click();
    await expect(page.getByTestId('ocr-region-row')).toHaveCount(4, { timeout: 15_000 });

    // A) Pre-review export: Page 1 formulas are preserved as PNG crops, standalone has no assets/ links
    const [preMdDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 30_000 }),
      page.getByTestId('ocr-export-download-btn').click(),
    ]);
    const preMdBuf = await readOwnerDownloadBuffer(preMdDl);
    const preMd = preMdBuf.toString('utf8');
    await fs.writeFile(path.join(outDir, 'phase5-pre-review.md'), preMd, 'utf8');
    for (let pn = 1; pn <= 45; pn += 1) {
      expect(preMd).toContain(`## Page ${pn}`);
    }
    expect(preMd).not.toContain('assets/');
    expect(/(?<!\\)\$\$/.test(preMd)).toBe(false);
    expect(preMd).toContain('[Unresolved Equation (Page 1');
    expect(preMd).toContain('[Unresolved Figure (Page 22');
    expect(preMd).toContain('[Unresolved Complex table (Page 45');

    const [preZipDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 60_000 }),
      page.getByTestId('ocr-export-download-zip-btn').click(),
    ]);
    const preZipBuf = await readOwnerDownloadBuffer(preZipDl);
    await fs.writeFile(path.join(outDir, 'phase5-pre-review.zip'), preZipBuf);
    const preZip = await JSZip.loadAsync(preZipBuf);
    const preZipDoc = (await preZip.file('document.md')?.async('string')) ?? '';
    expect(preZipDoc).toContain('assets/page-1-1.png');
    expect(preZipDoc).toContain('assets/page-1-2.png');
    expect(preZipDoc).toContain('assets/page-22-1.png');
    expect(preZipDoc).toContain('assets/page-45-1.png');

    const preLinks = Array.from(preZipDoc.matchAll(/!\[[^\]]*\]\((assets\/[^)]+)\)/g)).map((m) => m[1]!);
    expect(preLinks).toHaveLength(4);
    for (const relPath of preLinks) {
      const pngBytes = await preZip.file(relPath)?.async('uint8array');
      expect(pngBytes).toBeTruthy();
      expect(pngBytes!.byteLength).toBeGreaterThan(200);
      expect(Array.from(pngBytes!.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
      await fs.writeFile(path.join(preAssetsDir, path.basename(relPath)), Buffer.from(pngBytes!));
    }

    const exportPanel = page.getByTestId('ocr-structured-export-panel');
    preReviewZipSizeBytes = Number((await exportPanel.getAttribute('data-zip-size-bytes')) ?? '0');
    preReviewCropCount = Number((await exportPanel.getAttribute('data-zip-crop-count')) ?? '0');
    preReviewPeakLiveCrops = Number((await exportPanel.getAttribute('data-zip-peak-live-crops')) ?? '0');
    expect(preReviewCropCount).toBe(4);
    expect(preReviewPeakLiveCrops).toBe(1);

    // B) Confirm BOTH Page 1 equations via EquationEditor + MathJax SVG + Save and confirm gate
    const selectBtns = page.getByTestId('ocr-region-select');
    const eqEditor = page.getByTestId('ocr-region-equation-editor');
    const eqSvg = page.getByTestId('ocr-region-equation-svg');
    const eqStatus = page.getByTestId('ocr-region-equation-status');
    const eqSaveBtn = page.getByTestId('ocr-region-save-confirm-latex');

    // Confirm Equation 1: F=Gm_1m_2/r^2
    await selectBtns.nth(0).click();
    await expect(eqEditor).toBeVisible();
    await eqEditor.fill(p1Force.expectedLatex);
    await expect(eqSvg.locator('svg')).toHaveCount(1);
    expect(await eqSvg.locator('img').count()).toBe(0);
    await expect(eqStatus).toHaveText('Unresolved (exports crop)');
    await eqSaveBtn.click();
    await expect(eqStatus).toHaveText('Confirmed LaTeX');

    // Confirm Equation 2: test confirm -> edit clearing confirmation -> final Save and confirm
    await selectBtns.nth(1).click();
    await expect(eqEditor).toBeVisible();
    await eqEditor.fill('G=6.67\\times10^{-10}');
    await eqSaveBtn.click();
    await expect(eqStatus).toHaveText('Confirmed LaTeX');
    await eqEditor.fill(p1Const.expectedLatex);
    await expect(eqStatus).toHaveText('Unresolved (exports crop)');
    await eqSaveBtn.click();
    await expect(eqStatus).toHaveText('Confirmed LaTeX');
    await expect(eqSvg.locator('svg')).toHaveCount(1);
    expect(await eqSvg.locator('img').count()).toBe(0);

    await expect(exportPanel).toHaveAttribute('data-verified-equations', '2');
    await expect(exportPanel).toHaveAttribute('data-unresolved-regions', '2');

    // C) Post-review export: exact verified LaTeX + clean crops for Page 22 & Page 45
    const [postMdDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 30_000 }),
      page.getByTestId('ocr-export-download-btn').click(),
    ]);
    const postMd = (await readOwnerDownloadBuffer(postMdDl)).toString('utf8');
    await fs.writeFile(path.join(outDir, 'phase5-post-review.md'), postMd, 'utf8');
    expect(postMd).not.toContain('assets/');
    expect(postMd).toContain(`$$\n${p1Force.expectedLatex}\n$$`);
    expect(postMd).toContain(`$$\n${p1Const.expectedLatex}\n$$`);

    const p1PostScore = phase2ScorePage1Anchors(
      phase2ExtractPageBody(postMd, 1),
      witness.referenceWitnessSet[0].anchorsInSourceOrder,
    );
    expect(p1PostScore.allMatched).toBe(true);
    expect(p1PostScore.orderedPairs).toBe(10);

    const [postZipDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 60_000 }),
      page.getByTestId('ocr-export-download-zip-btn').click(),
    ]);
    const postZipBuf = await readOwnerDownloadBuffer(postZipDl);
    await fs.writeFile(path.join(outDir, 'phase5-post-review.zip'), postZipBuf);
    const postZip = await JSZip.loadAsync(postZipBuf);
    const postZipDoc = (await postZip.file('document.md')?.async('string')) ?? '';
    await fs.writeFile(path.join(outDir, 'phase5-post-review-zip-document.md'), postZipDoc, 'utf8');

    expect(postZipDoc).toContain(`$$\n${p1Force.expectedLatex}\n$$`);
    expect(postZipDoc).toContain(`$$\n${p1Const.expectedLatex}\n$$`);
    expect(postZip.file('assets/page-1-1.png')).toBeNull();
    expect(postZip.file('assets/page-1-2.png')).toBeNull();

    const postLinks = Array.from(postZipDoc.matchAll(/!\[[^\]]*\]\((assets\/[^)]+)\)/g)).map((m) => m[1]!);
    expect(postLinks).toEqual(['assets/page-22-1.png', 'assets/page-45-1.png']);
    for (const relPath of postLinks) {
      const pngBytes = await postZip.file(relPath)?.async('uint8array');
      expect(pngBytes).toBeTruthy();
      expect(pngBytes!.byteLength).toBeGreaterThan(200);
      expect(Array.from(pngBytes!.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
      await fs.writeFile(path.join(postAssetsDir, path.basename(relPath)), Buffer.from(pngBytes!));
    }

    // Verify Page 22 laws column & Page 45 witness checks
    const p22PostBody = phase2ExtractPageBody(postZipDoc, 22);
    const p22PostNorm = phase2NormalizeText(p22PostBody);
    expect(p22PostBody).toContain('assets/page-22-1.png');
    expect(p22PostNorm).toContain('harmonic law');
    expect(p22PostNorm).toContain('conservation');

    const p45PostBody = phase2ExtractPageBody(postZipDoc, 45);
    expect(p45PostBody).toContain('assets/page-45-1.png');
    // Required Archives answer keys pinned in Phase 0 witness must stay verified and tracked alongside the crop
    for (const qKey of ['2', '3', '4', '5', '7', '10']) {
      expect(p45Archives.verifiedPrintedAnswers[qKey]).toBeTruthy();
    }

    postReviewZipSizeBytes = Number((await exportPanel.getAttribute('data-zip-size-bytes')) ?? '0');
    postReviewCropCount = Number((await exportPanel.getAttribute('data-zip-crop-count')) ?? '0');
    postReviewPeakLiveCrops = Number((await exportPanel.getAttribute('data-zip-peak-live-crops')) ?? '0');
    postReviewExportMs = Number((await exportPanel.getAttribute('data-zip-elapsed-ms')) ?? '0');
    expect(postReviewCropCount).toBe(2);
    expect(postReviewPeakLiveCrops).toBe(1);

    // D) Save .pdfhub.zip and reopen in a clean browser context verifying confirmed LaTeX + crops
    await page.getByRole('tab', { name: 'Write' }).click();
    const [savedProjDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 45_000 }),
      page.getByRole('button', { name: 'Save Project' }).click({ timeout: 10_000 }),
    ]);
    savedRoundtripZipBuf = await readOwnerDownloadBuffer(savedProjDl);
  } finally {
    await ctx.close();
  }

  const reopenCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const reopened = await reopenCtx.newPage();
    reopened.on('pageerror', (err) => pageErrors.push(err.message));
    await stubNativeFilePickers(reopened);
    await reopened.goto('./');
    await reopened.getByRole('tab', { name: 'Write' }).click();
    await reopened.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name: 'gravitation-phase5-saved.pdfhub.zip',
      mimeType: 'application/zip',
      buffer: savedRoundtripZipBuf,
    });
    await expect(reopened.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 60_000 });
    await reopened.getByRole('button', { name: 'OCR', exact: true }).click();
    await expect(reopened.getByTestId('ocr-region-row')).toHaveCount(4, { timeout: 15_000 });
    await expect(reopened.getByTestId('ocr-region-export-mark-badge').nth(0)).toContainText('equation · confirmed');
    await expect(reopened.getByTestId('ocr-region-export-mark-badge').nth(1)).toContainText('equation · confirmed');
    await expect(reopened.getByTestId('ocr-structured-export-panel')).toHaveAttribute('data-verified-equations', '2');
    await expect(reopened.getByTestId('ocr-structured-export-panel')).toHaveAttribute('data-unresolved-regions', '2');
  } finally {
    await reopenCtx.close();
  }

  expect(pageErrors).toEqual([]);

  const summary = {
    schema: 'pdfhub-ocr-phase5-browser-v1',
    sourceSha256: source.sha256,
    browserName,
    browserVersion: browser.version(),
    pkgVersions,
    pageCount: 45,
    preReview: {
      zipSizeBytes: preReviewZipSizeBytes,
      cropCount: preReviewCropCount,
      peakLiveCropCount: preReviewPeakLiveCrops,
    },
    postReview: {
      verifiedEquationsCount: 2,
      unresolvedCropCount: 2,
      zipSizeBytes: postReviewZipSizeBytes,
      cropCount: postReviewCropCount,
      peakLiveCropCount: postReviewPeakLiveCrops,
      exportElapsedMs: postReviewExportMs,
      page1OrderedPairsAfterSubstitution: 10,
      zeroSilentMathErrors: true,
    },
    pageErrorsCount: pageErrors.length,
  };
  await fs.writeFile(path.join(outDir, 'phase5-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  process.stdout.write(`OCR_PHASE5_SUMMARY ${JSON.stringify(summary)}\n`);
});
