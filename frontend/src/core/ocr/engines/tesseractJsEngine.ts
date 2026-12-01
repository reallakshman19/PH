import type { PdfRect } from '../../writer-v2/types';
import type {
  OcrAnyBlock,
  OcrDocumentResult,
  OcrLine,
  OcrPageResult,
  OcrWord,
} from '../types';
import {
  clampOcrConfidence,
  normalizeOcrText,
  validateOcrDocumentResult,
} from '../types';
import { cloneOcrAffineTransform } from '../ocrViewportGeometry';
import {
  isOperationCancelledError,
  raceWithAbort,
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import type {
  OcrEngine,
  OcrEngineInput,
  OcrEnginePageInput,
} from './ocrEngineContract';
import {
  determineFallbackPsm,
  determinePrimaryPsm,
  selectBestRecognitionPass,
  shouldTriggerMultiPass,
} from './tesseractPsmStrategy';
import {
  applyEngineeringDictionaryToTesseractData,
} from './engineeringDictionary';
import {
  detectOcrTables,
} from '../tables/ocrTableDetector';
import { OCR_ASSET_DIRECTORY, OCR_LANGUAGE_CODES, OCR_WORKER_FILE } from './ocrAssetLayout';

const STARTUP_TIMEOUT_MS = 30_000;

function bundledAssetBase(): URL {
  const base = import.meta.env.BASE_URL;
  // Relative static builds run their JS chunks (including worker chunks)
  // one level below the app root. Absolute bases also work from nested routes.
  const root = base.startsWith('.')
    ? new URL('../', import.meta.url)
    : new URL(base, globalThis.location.href);
  return new URL(`${OCR_ASSET_DIRECTORY}/`, root);
}

export interface TesseractJsEngineOptions {
  recognizer?: TesseractRecognizer;
  imageSourceFactory?: TesseractImageSourceFactory;
  workerFactory?: TesseractWorkerFactory;
  now?: () => string;
}

export type TesseractImageSource = string | Blob | Uint8Array;

export type TesseractImageSourceFactory = (
  page: OcrEnginePageInput,
) => Promise<{
  source: TesseractImageSource;
  dispose?: () => void;
}>;

export interface TesseractRecognizerInput {
  image: TesseractImageSource;
  language: string;
  page: OcrEnginePageInput;
  profileId?: string;
  multiPass?: boolean;
  domainLexicon?: 'general' | 'engineering' | 'none';
  userPreferredPsm?: string;
  preserveInterwordSpaces?: boolean;
  signal?: AbortSignal;
  worker?: TesseractWorkerLike;
}

export interface TesseractRecognizer {
  recognize(input: TesseractRecognizerInput): Promise<TesseractRecognizeData>;
}

export type TesseractWorkerFactory = (language: string) => Promise<TesseractWorkerLike>;

export interface TesseractWorkerLike {
  recognize(
    image: TesseractImageSource,
    options?: Record<string, unknown>,
    output?: { blocks?: boolean },
  ): Promise<{
    data: TesseractRecognizeData;
  }>;
  setParameters?(params: Record<string, string>): Promise<unknown>;
  terminate(): Promise<void>;
}

export interface TesseractRecognizeData {
  text?: string;
  confidence?: number;
  words?: TesseractTextNode[];
  lines?: TesseractTextNode[];
  paragraphs?: TesseractTextNode[];
  blocks?: TesseractTextNode[];
}

export interface TesseractTextNode {
  text?: string;
  confidence?: number;
  bbox?: TesseractBbox;
  words?: TesseractTextNode[];
  lines?: TesseractTextNode[];
  paragraphs?: TesseractTextNode[];
  blocks?: TesseractTextNode[];
}

export interface TesseractBbox {
  x0?: number;
  y0?: number;
  x1?: number;
  y1?: number;
}

export function createTesseractJsEngine(
  options: TesseractJsEngineOptions = {},
): OcrEngine {
  const recognizer = options.recognizer ?? createDefaultTesseractRecognizer({
    workerFactory: options.workerFactory,
  });

  const imageSourceFactory =
    options.imageSourceFactory ?? createDefaultTesseractImageSource;

  const now = options.now ?? (() => new Date().toISOString());

  return {
    id: 'tesseract-js',
    label: 'Tesseract.js OCR',
    supportsTables: true,
    supportsLayout: true,
    supportsSearchablePdf: false,

    async recognize(input: OcrEngineInput): Promise<OcrDocumentResult> {
      const language = resolveTesseractLanguage(input.profile.languageHints);
      const pages: OcrPageResult[] = [];

      let pooledWorker: TesseractWorkerLike | null = null;
      let pooledStartupError: unknown;
      if (input.pages.length > 1 && !options.recognizer) {
        const startup = (options.workerFactory ?? createDefaultTesseractWorker)(language);
        try {
          pooledWorker = await raceWithAbort(startup, input.abortSignal, 'start Tesseract worker', () => {
            void startup.then((worker) => worker.terminate()).catch(() => undefined);
          });
        } catch (error) {
          if (isOperationCancelledError(error)) throw error;
          // Do not repeat the same asset startup for every sheet in the job.
          pooledStartupError = error ?? new Error('The OCR worker did not start.');
        }
      }

      try {
        for (const page of input.pages) {
          throwIfAborted(input.abortSignal, `OCR page ${page.pageIndex + 1}`);
          if (pooledStartupError) {
            pages.push(createFailedTesseractPageResult({
              page, language, message: getTesseractErrorMessage(pooledStartupError),
            }));
            continue;
          }
          const imageSource = await raceWithAbort(
            imageSourceFactory(page),
            input.abortSignal,
            `prepare OCR image for page ${page.pageIndex + 1}`,
          );

          try {
            const recognitionPromise = recognizer.recognize({
              image: imageSource.source,
              language,
              page,
              profileId: input.profile.id,
              multiPass: input.profile.multiPass,
              domainLexicon: input.profile.domainLexicon,
              preserveInterwordSpaces: input.profile.preserveInterwordSpaces,
              signal: input.abortSignal,
              worker: pooledWorker ?? undefined,
            });
            const data = await raceWithAbort(
              recognitionPromise,
              input.abortSignal,
              `recognize OCR page ${page.pageIndex + 1}`,
            );
            throwIfAborted(input.abortSignal, `store OCR page ${page.pageIndex + 1}`);
            pages.push(
              tesseractDataToOcrPageResult({
                data,
                page,
                language,
                detectTables: input.profile.detectTables,
              }),
            );
          } catch (error) {
            if (isOperationCancelledError(error)) throw error;
            pages.push(createFailedTesseractPageResult({
              page,
              language,
              message: getTesseractErrorMessage(error),
            }));
          } finally {
            imageSource.dispose?.();
          }
        }
      } finally {
        if (pooledWorker) {
          await pooledWorker.terminate().catch(() => undefined);
        }
      }

      throwIfAborted(input.abortSignal, 'finalize OCR document');
      const result: OcrDocumentResult = {
        documentFingerprint: input.documentFingerprint,
        createdAt: now(),
        engineId: 'tesseract-js',
        profileId: input.profile.id,
        pages,
        diagnostics: [],
      };
      const validation = validateOcrDocumentResult(result);
      return {
        ...result,
        diagnostics: [...result.diagnostics, ...validation.diagnostics],
      };
    },
  };
}

export const tesseractJsEngine = createTesseractJsEngine();

export function tesseractDataToOcrPageResult(input: {
  data: TesseractRecognizeData;
  page: OcrEnginePageInput;
  language: string;
  detectTables?: boolean;
}): OcrPageResult {
  const wordNodes = collectTesseractWords(input.data);
  const lineNodes = collectTesseractLines(input.data);
  const blockNodes = collectTesseractBlocks(input.data);

  const words = wordNodes.map((node, index) =>
    tesseractNodeToOcrWord({
      node,
      index,
      page: input.page,
      lineId: inferParentLineId(node, lineNodes, input.page.pageIndex),
      blockId: inferParentBlockId(node, blockNodes, input.page.pageIndex),
    }),
  );

  const lines = lineNodes.length > 0
    ? lineNodes.map((node, index) =>
        tesseractNodeToOcrLine({
          node,
          index,
          page: input.page,
          words,
        }),
      )
    : synthesizeLinesFromWords({
        page: input.page,
        words,
      });

  const rawBlocks = blockNodes.length > 0
    ? blockNodes.map((node, index) =>
        tesseractNodeToOcrBlock({
          node,
          index,
          page: input.page,
          lines,
          words,
        }),
      )
    : synthesizeBlocksFromLines({
        page: input.page,
        lines,
        words,
        fallbackText: input.data.text ?? '',
        fallbackConfidence: normalizeTesseractConfidence(input.data.confidence),
      });

  const shouldDetectTables = input.detectTables ?? true;
  const detectedTables = shouldDetectTables
    ? detectOcrTables({
        words,
        lines,
        pageWidth: input.page.width,
        pageHeight: input.page.height,
        pageIndex: input.page.pageIndex,
      })
    : [];

  const filteredBlocks = detectedTables.length > 0
    ? rawBlocks.filter((block) => {
        if (!block.bbox) return true;
        const b = block.bbox;
        return !detectedTables.some((table) => {
          if (!table.bbox) return false;
          const t = table.bbox;
          const overlapX = Math.max(
            0,
            Math.min(b.x + b.width, t.x + t.width) - Math.max(b.x, t.x),
          );
          const overlapY = Math.max(
            0,
            Math.min(b.y + b.height, t.y + t.height) - Math.max(b.y, t.y),
          );
          const overlapArea = overlapX * overlapY;
          const blockArea = Math.max(1, b.width * b.height);
          return overlapArea / blockArea >= 0.75;
        });
      })
    : rawBlocks;

  const blocks: OcrAnyBlock[] = [
    ...(input.page.region ? filteredBlocks.filter((block) => block.text?.trim()) : filteredBlocks),
    ...detectedTables,
  ];
  const viewportTransform = cloneOcrAffineTransform(input.page.viewportTransform);

  return {
    pageIndex: input.page.pageIndex,
    // Reaching this converter means recognition ran. An empty selected
    // rectangle is a completed crop, unlike an unverified whole scan page.
    status: input.page.region || words.length > 0 || lines.length > 0 || blocks.length > 0
      ? 'success'
      : 'partial',
    pageType: input.page.region ? 'mixed' : 'scanned',
    ...(input.page.pixelToPdfTransform
      ? { geometryProvenance: 'pdf-user-space-v2' as const }
      : {}),
    ...(viewportTransform ? { viewportTransform } : {}),
    orientationDeg: 0,
    languageHints: [input.language],
    width: input.page.width,
    height: input.page.height,
    words,
    lines,
    blocks,
    diagnostics: [],
    pageNumber: input.page.pageIndex + 1,
  };
}

export function resolveTesseractLanguage(
  languageHints: string[],
): string {
  const normalized = languageHints
    .map((language) => language.trim())
    .filter(Boolean);

  if (normalized.length === 0) {
    return 'eng';
  }

  return normalized.join('+');
}

export async function createDefaultTesseractImageSource(
  page: OcrEnginePageInput,
): Promise<{
  source: TesseractImageSource;
  dispose?: () => void;
}> {
  if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
    const blob = new Blob([page.imageBytes.buffer as ArrayBuffer], {
      type: inferImageMimeType(page.imageBytes),
    });
    const url = URL.createObjectURL(blob);

    return {
      source: url,
      dispose: () => URL.revokeObjectURL(url),
    };
  }

  return {
    source: page.imageBytes,
  };
}

export function createDefaultTesseractRecognizer(input: {
  workerFactory?: TesseractWorkerFactory;
} = {}): TesseractRecognizer {
  return {
    async recognize({
      image,
      language,
      page,
      profileId,
      multiPass,
      domainLexicon,
      userPreferredPsm,
      preserveInterwordSpaces,
      signal,
      worker: providedWorker,
    }: TesseractRecognizerInput): Promise<TesseractRecognizeData> {
      const workerFactory = input.workerFactory ?? createDefaultTesseractWorker;
      let activeWorker: TesseractWorkerLike | null = null;
      let terminationPromise: Promise<void> | null = null;
      const isExternalWorker = Boolean(providedWorker);

      const terminateOnce = (workerOverride?: TesseractWorkerLike) => {
        if (isExternalWorker) return Promise.resolve();
        const targetWorker = workerOverride ?? activeWorker;
        if (!targetWorker) return Promise.resolve();
        terminationPromise ??= targetWorker.terminate().catch(() => undefined);
        return terminationPromise;
      };

      const workerPromise = providedWorker
        ? Promise.resolve(providedWorker)
        : workerFactory(language).then((createdWorker) => {
            activeWorker = createdWorker;
            return createdWorker;
          });

      const worker = await raceWithAbort(
        workerPromise,
        signal,
        'start Tesseract worker',
        () => {
          void workerPromise
            .then((lateWorker) => terminateOnce(lateWorker))
            .catch(() => undefined);
        },
      );

      try {
        const isRegionCrop = Boolean(page.region);
        const primaryPsm = determinePrimaryPsm({
          isRegionCrop,
          width: page.width,
          height: page.height,
          profileId,
          userPreferredPsm,
        });

        const shouldPreserveSpaces = preserveInterwordSpaces ?? true;

        if (worker.setParameters) {
          await raceWithAbort(
            worker.setParameters({
              tessedit_pageseg_mode: primaryPsm,
              preserve_interword_spaces: shouldPreserveSpaces ? '1' : '0',
            }),
            signal,
            'configure Tesseract parameters',
            () => { void terminateOnce(); },
          );
        }

        const recognitionPromise = worker.recognize(image, {}, { blocks: true });
        const result = await raceWithAbort<{ data: TesseractRecognizeData }>(
          recognitionPromise,
          signal,
          'run Tesseract recognition',
          () => { void terminateOnce(); },
        );
        let data = result.data;

        // Check if multi-pass fallback should run
        const words = collectTesseractWords(data);
        const avgConf = averageConfidence(words.map((w) => w.confidence ?? 0));

        const isMultiPassActive = multiPass ?? (
          isRegionCrop
          || profileId === 'engineering-drawing'
          || profileId === 'low-quality-scan'
        );

        if (
          isMultiPassActive
          && shouldTriggerMultiPass({
            wordsCount: words.length,
            averageConfidence: avgConf,
            primaryPsm,
            multiPassEnabled: true,
          })
        ) {
          try {
            const fallbackPsm = determineFallbackPsm(primaryPsm, isRegionCrop);
            if (worker.setParameters) {
              await raceWithAbort(
                worker.setParameters({
                  tessedit_pageseg_mode: fallbackPsm,
                  preserve_interword_spaces: shouldPreserveSpaces ? '1' : '0',
                }),
                signal,
                'configure Tesseract fallback parameters',
                () => { void terminateOnce(); },
              );
            }
            const fallbackResult = await raceWithAbort<{ data: TesseractRecognizeData }>(
              worker.recognize(image, {}, { blocks: true }),
              signal,
              'run Tesseract fallback recognition',
              () => { void terminateOnce(); },
            );

            const fallbackData = fallbackResult.data;
            const fallbackWords = collectTesseractWords(fallbackData);
            const fallbackAvgConf = averageConfidence(fallbackWords.map((w) => w.confidence ?? 0));

            const best = selectBestRecognitionPass(
              { wordsCount: words.length, averageConfidence: avgConf, text: data.text },
              { wordsCount: fallbackWords.length, averageConfidence: fallbackAvgConf, text: fallbackData.text },
            );

            if (best === 'B') {
              data = fallbackData;
            }
          } catch (fallbackError) {
            if (isOperationCancelledError(fallbackError)) throw fallbackError;
            // Keep a usable primary pass, but don't report a verified empty
            // crop when its empty primary pass could not be followed up.
            if (isRegionCrop && words.length === 0 && !data.text?.trim()) throw fallbackError;
          }
        }

        // Apply domain engineering lexicon if enabled (default true unless explicitly 'none')
        if (domainLexicon !== 'none') {
          data = applyEngineeringDictionaryToTesseractData(data);
        }

        return data;
      } finally {
        await terminateOnce();
      }
    },
  };
}

export async function createDefaultTesseractWorker(
  language: string,
): Promise<TesseractWorkerLike> {
  const supportedLanguages: readonly string[] = OCR_LANGUAGE_CODES;
  const unsupported = language.split('+').filter((code) => !supportedLanguages.includes(code));
  if (unsupported.length) {
    throw new Error(`OCR language not included in this build: ${unsupported.join(', ')}.`);
  }
  const assets = bundledAssetBase();
  const tesseract = await import('tesseract.js');

  // Tesseract rejects the public startup promise for a script load failure,
  // but language/core initialization failures can reach only errorHandler.
  // Bridge that callback without throwing a second global error.
  return new Promise<TesseractWorkerLike>((resolve, reject) => {
    let settled = false;
    let ready = false;
    const failStartup = (cause: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      const detail = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
      reject(new Error(`Could not start the OCR engine. Reload PDF Hub if retrying does not help.${detail ? ` (${detail})` : ''}`));
    };
    const deadline = setTimeout(() => failStartup('Timed out loading the bundled OCR assets'), STARTUP_TIMEOUT_MS);
    void tesseract.createWorker(language, undefined, {
      workerPath: new URL(OCR_WORKER_FILE, assets).href,
      workerBlobURL: false,
      corePath: new URL('core/', assets).href,
      langPath: new URL('lang/', assets).href,
      cachePath: OCR_ASSET_DIRECTORY,
      errorHandler: (cause) => {
        // After startup, Tesseract rejects the individual failed job.
        if (!ready) failStartup(cause);
      },
    }).then((worker) => {
      if (settled) {
        void worker.terminate().catch(() => undefined);
        return;
      }
      settled = true;
      ready = true;
      clearTimeout(deadline);
      resolve(worker as unknown as TesseractWorkerLike);
    }, failStartup);
  });
}

function getTesseractErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' && error.trim() ? error : 'Tesseract.js OCR failed.';
}

function collectTesseractWords(
  data: TesseractRecognizeData,
): TesseractTextNode[] {
  if (Array.isArray(data.words) && data.words.length > 0) {
    return data.words;
  }

  const fromLines = flattenNodes(data.lines, 'words');

  if (fromLines.length > 0) {
    return fromLines;
  }

  const fromParagraphs = flattenNodes(data.paragraphs, 'words');

  if (fromParagraphs.length > 0) {
    return fromParagraphs;
  }

  const fromBlocks = flattenNodes(data.blocks, 'words');
  if (fromBlocks.length > 0) return fromBlocks;

  const fromBlockLines = flattenNodes(flattenNodes(data.blocks, 'lines'), 'words');
  if (fromBlockLines.length > 0) return fromBlockLines;

  const fromNestedBlocks = flattenNodes(
    flattenNodes(flattenNodes(data.blocks, 'paragraphs'), 'lines'),
    'words',
  );
  if (fromNestedBlocks.length > 0) return fromNestedBlocks;

  return data.text
    ? createFallbackWordNodesFromText(data.text, data.confidence)
    : [];
}

function collectTesseractLines(
  data: TesseractRecognizeData,
): TesseractTextNode[] {
  if (Array.isArray(data.lines) && data.lines.length > 0) {
    return data.lines;
  }

  const fromParagraphs = flattenNodes(data.paragraphs, 'lines');

  if (fromParagraphs.length > 0) {
    return fromParagraphs;
  }

  const fromBlocks = flattenNodes(data.blocks, 'lines');
  if (fromBlocks.length > 0) return fromBlocks;

  const fromNestedBlocks = flattenNodes(
    flattenNodes(data.blocks, 'paragraphs'),
    'lines',
  );
  if (fromNestedBlocks.length > 0) return fromNestedBlocks;

  if (data.text) {
    return data.text
      .split(/\r?\n/)
      .map((text) => text.trim())
      .filter(Boolean)
      .map((text) => ({
        text,
        confidence: data.confidence,
      }));
  }

  return [];
}

function collectTesseractBlocks(
  data: TesseractRecognizeData,
): TesseractTextNode[] {
  if (Array.isArray(data.blocks) && data.blocks.length > 0) {
    return data.blocks;
  }

  if (Array.isArray(data.paragraphs) && data.paragraphs.length > 0) {
    return data.paragraphs;
  }

  if (data.text) {
    return [
      {
        text: data.text,
        confidence: data.confidence,
      },
    ];
  }

  return [];
}

function flattenNodes(
  nodes: TesseractTextNode[] | undefined,
  key: 'words' | 'lines' | 'paragraphs' | 'blocks',
): TesseractTextNode[] {
  return (nodes ?? []).flatMap((node) => node[key] ?? []);
}

function tesseractNodeToOcrWord(input: {
  node: TesseractTextNode;
  index: number;
  page: OcrEnginePageInput;
  lineId?: string;
  blockId?: string;
}): OcrWord {
  const text = sanitizeOcrText(input.node.text ?? '');
  const bbox = tesseractBboxToPdfRect(
    input.node.bbox,
    input.page,
    createFallbackWordRect(input.index, input.page),
  );

  return {
    id: `tess-word-${input.page.pageIndex}-${input.index + 1}`,
    pageIndex: input.page.pageIndex,
    text,
    normalizedText: normalizeOcrText(text),
    confidence: normalizeTesseractConfidence(input.node.confidence),
    bbox,
    lineId: input.lineId,
    blockId: input.blockId,
  };
}

function tesseractNodeToOcrLine(input: {
  node: TesseractTextNode;
  index: number;
  page: OcrEnginePageInput;
  words: OcrWord[];
}): OcrLine {
  const id = `tess-line-${input.page.pageIndex}-${input.index + 1}`;
  const text = sanitizeOcrText(input.node.text ?? '');
  const bbox = tesseractBboxToPdfRect(
    input.node.bbox,
    input.page,
    unionRectsOrFallback(
      input.words
        .filter((word) => word.text && text.includes(word.text))
        .map((word) => word.bbox),
      createFallbackLineRect(input.index, input.page),
    ),
  );

  const wordIds = input.words
    .filter((word) => rectsIntersect(word.bbox, bbox))
    .map((word) => word.id);

  return {
    id,
    pageIndex: input.page.pageIndex,
    text,
    confidence: normalizeTesseractConfidence(input.node.confidence),
    bbox,
    wordIds,
  };
}

function tesseractNodeToOcrBlock(input: {
  node: TesseractTextNode;
  index: number;
  page: OcrEnginePageInput;
  lines: OcrLine[];
  words: OcrWord[];
}): OcrAnyBlock {
  const id = `tess-block-${input.page.pageIndex}-${input.index + 1}`;
  const text = sanitizeOcrText(input.node.text ?? '');
  const bbox = tesseractBboxToPdfRect(
    input.node.bbox,
    input.page,
    unionRectsOrFallback(
      input.lines.map((line) => line.bbox),
      {
        x: 0,
        y: 0,
        width: input.page.width,
        height: input.page.height,
      },
    ),
  );

  return {
    id,
    type: 'paragraph',
    pageIndex: input.page.pageIndex,
    bbox,
    rect: bbox,
    text,
    confidence: normalizeTesseractConfidence(input.node.confidence),
    lineIds: input.lines
      .filter((line) => rectsIntersect(line.bbox, bbox))
      .map((line) => line.id),
    wordIds: input.words
      .filter((word) => rectsIntersect(word.bbox, bbox))
      .map((word) => word.id),
  };
}

function synthesizeLinesFromWords(input: {
  page: OcrEnginePageInput;
  words: OcrWord[];
}): OcrLine[] {
  if (input.words.length === 0) {
    return [];
  }

  const sorted = [...input.words].sort((a, b) => {
    const yDelta = b.bbox.y - a.bbox.y;
    if (Math.abs(yDelta) > 8) return yDelta;
    return a.bbox.x - b.bbox.x;
  });

  const groups: OcrWord[][] = [];

  for (const word of sorted) {
    const existing = groups.find((group) =>
      Math.abs(group[0].bbox.y - word.bbox.y) <= 8,
    );

    if (existing) {
      existing.push(word);
    } else {
      groups.push([word]);
    }
  }

  return groups.map((group, index) => {
    const ordered = [...group].sort((a, b) => a.bbox.x - b.bbox.x);
    const bbox = unionRectsOrFallback(
      ordered.map((word) => word.bbox),
      createFallbackLineRect(index, input.page),
    );

    return {
      id: `tess-line-${input.page.pageIndex}-${index + 1}`,
      pageIndex: input.page.pageIndex,
      text: ordered.map((word) => word.text).join(' '),
      confidence: averageConfidence(ordered.map((word) => word.confidence)),
      bbox,
      wordIds: ordered.map((word) => word.id),
    };
  });
}

function synthesizeBlocksFromLines(input: {
  page: OcrEnginePageInput;
  lines: OcrLine[];
  words: OcrWord[];
  fallbackText: string;
  fallbackConfidence: number;
}): OcrAnyBlock[] {
  const bbox = unionRectsOrFallback(
    input.lines.map((line) => line.bbox),
    {
      x: 0,
      y: 0,
      width: input.page.width,
      height: input.page.height,
    },
  );

  return [
    {
      id: `tess-block-${input.page.pageIndex}-1`,
      type: 'paragraph',
      pageIndex: input.page.pageIndex,
      bbox,
      rect: bbox,
      text: input.lines.length > 0
        ? input.lines.map((line) => line.text).join('\n')
        : sanitizeOcrText(input.fallbackText),
      confidence: input.lines.length > 0
        ? averageConfidence(input.lines.map((line) => line.confidence))
        : input.fallbackConfidence,
      lineIds: input.lines.map((line) => line.id),
      wordIds: input.words.map((word) => word.id),
    },
  ];
}

export function normalizeTesseractConfidence(
  confidence: number | undefined,
): number {
  if (!Number.isFinite(confidence)) {
    return 0;
  }

  const value = confidence as number;

  return value > 1
    ? clampOcrConfidence(value / 100)
    : clampOcrConfidence(value);
}

export function tesseractBboxToPdfRect(
  bbox: TesseractBbox | undefined,
  page: Pick<OcrEnginePageInput, 'height' | 'pixelToPdfTransform'>,
  fallback: PdfRect,
): PdfRect {
  if (
    !bbox
    || !Number.isFinite(bbox.x0)
    || !Number.isFinite(bbox.y0)
    || !Number.isFinite(bbox.x1)
    || !Number.isFinite(bbox.y1)
  ) {
    return fallback;
  }

  const x0 = Number(bbox.x0);
  const y0 = Number(bbox.y0);
  const x1 = Number(bbox.x1);
  const y1 = Number(bbox.y1);

  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const topFromImage = Math.min(y0, y1);
  const bottomFromImage = Math.max(y0, y1);

  // Tesseract boxes are relative to the *cropped image in pixels*.
  // Map all four corners through the captured inverse PDF.js transform:
  // rotation and CropBox offsets make a simple Y-flip or scale invalid.
  if (page.pixelToPdfTransform) {
    const [a, b, c, d, e, f] = page.pixelToPdfTransform;
    const points = [
      [left, topFromImage],
      [right, topFromImage],
      [left, bottomFromImage],
      [right, bottomFromImage],
    ].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
    const minX = Math.min(...points.map(([x]) => x));
    const maxX = Math.max(...points.map(([x]) => x));
    const minY = Math.min(...points.map(([, y]) => y));
    const maxY = Math.max(...points.map(([, y]) => y));
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  // Legacy callers supply 1:1 full-page images without transform metadata.
  // Preserve their established interpretation; rasterized PDF input always
  // supplies an explicit pixelToPdfTransform.
  return {
    x: left,
    y: Math.max(0, page.height - bottomFromImage),
    width: Math.max(0, right - left),
    height: Math.max(0, bottomFromImage - topFromImage),
  };
}

function inferParentLineId(
  node: TesseractTextNode,
  lines: TesseractTextNode[],
  pageIndex: number,
): string | undefined {
  const index = lines.findIndex((line) =>
    line.text && node.text && line.text.includes(node.text),
  );

  return index >= 0
    ? `tess-line-${pageIndex}-${index + 1}`
    : undefined;
}

function inferParentBlockId(
  node: TesseractTextNode,
  blocks: TesseractTextNode[],
  pageIndex: number,
): string | undefined {
  const index = blocks.findIndex((block) =>
    block.text && node.text && block.text.includes(node.text),
  );

  return index >= 0
    ? `tess-block-${pageIndex}-${index + 1}`
    : undefined;
}

function createFailedTesseractPageResult(input: {
  page: OcrEnginePageInput;
  language: string;
  message: string;
}): OcrPageResult {
  const viewportTransform = cloneOcrAffineTransform(input.page.viewportTransform);

  return {
    pageIndex: input.page.pageIndex,
    status: 'failed',
    pageType: 'unknown',
    ...(viewportTransform ? { viewportTransform } : {}),
    orientationDeg: 0,
    languageHints: [input.language],
    width: input.page.width,
    height: input.page.height,
    words: [],
    lines: [],
    blocks: [],
    diagnostics: [
      {
        level: 'error',
        code: 'OCR_ENGINE_FAILED',
        pageIndex: input.page.pageIndex,
        message: input.message,
      },
    ],
    pageNumber: input.page.pageIndex + 1,
  };
}

function createFallbackWordNodesFromText(
  text: string,
  confidence: number | undefined,
): TesseractTextNode[] {
  return sanitizeOcrText(text)
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => ({
      text: word,
      confidence,
    }));
}

function createFallbackWordRect(
  index: number,
  page: OcrEnginePageInput,
): PdfRect {
  const x = 72 + (index % 8) * 56;
  const y = Math.max(24, page.height - 96 - Math.floor(index / 8) * 18);

  return {
    x,
    y,
    width: 48,
    height: 14,
  };
}

function createFallbackLineRect(
  index: number,
  page: OcrEnginePageInput,
): PdfRect {
  return {
    x: 72,
    y: Math.max(24, page.height - 96 - index * 18),
    width: Math.max(1, page.width - 144),
    height: 14,
  };
}

function unionRectsOrFallback(
  rects: PdfRect[],
  fallback: PdfRect,
): PdfRect {
  const validRects = rects.filter((rect) =>
    Number.isFinite(rect.x)
    && Number.isFinite(rect.y)
    && Number.isFinite(rect.width)
    && Number.isFinite(rect.height)
    && rect.width >= 0
    && rect.height >= 0,
  );

  if (validRects.length === 0) {
    return fallback;
  }

  const minX = Math.min(...validRects.map((rect) => rect.x));
  const minY = Math.min(...validRects.map((rect) => rect.y));
  const maxX = Math.max(...validRects.map((rect) => rect.x + rect.width));
  const maxY = Math.max(...validRects.map((rect) => rect.y + rect.height));

  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function rectsIntersect(
  a: PdfRect,
  b: PdfRect,
): boolean {
  const ax2 = a.x + a.width;
  const ay2 = a.y + a.height;
  const bx2 = b.x + b.width;
  const by2 = b.y + b.height;

  return a.x < bx2
    && ax2 > b.x
    && a.y < by2
    && ay2 > b.y;
}

function averageConfidence(
  values: number[],
): number {
  const finite = values.filter((value) => Number.isFinite(value));

  if (finite.length === 0) {
    return 0;
  }

  return clampOcrConfidence(
    finite.reduce((sum, value) => sum + value, 0) / finite.length,
  );
}

function sanitizeOcrText(
  text: string,
): string {
  let result = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0) continue;
    if (code >= 1 && code <= 8) continue;
    if (code === 11 || code === 12) continue;
    if (code >= 14 && code <= 31) continue;
    result += text[i];
  }
  return result.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function inferImageMimeType(
  bytes: Uint8Array,
): string {
  if (
    bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
  ) {
    return 'image/png';
  }

  if (
    bytes[0] === 0xff
    && bytes[1] === 0xd8
    && bytes[2] === 0xff
  ) {
    return 'image/jpeg';
  }

  return 'image/png';
}
