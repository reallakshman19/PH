import {recoverStraightRulePass} from './recoverStraightRulePass';
import {fractionLineOwner} from './fractionLineOwner';
import {cloneNumericFractionEvidence} from './numericFractionEvidence';
import {recoverRasterFractionReview,type RasterFractionReview} from './recoverRasterFractionReview';
import {acquireRasterFigures} from '../layout/acquireRasterFigures';
import {rasterRuledTables,type RasterRuleEvidence} from '../tables/rasterRuledTables';
import {hasSeparatedRecognitionLanes,preservesRecognitionEvidence} from './recognitionPassGeometry';
import {restoreScanGeometry} from '../preprocessing/scanSourceGeometry';
import {captureRasterWordEvidence,captureRasterLineBaseline} from './rasterSymbolEvidence';
import { inferEngineeringScripts } from './engineeringScriptGeometry';
import { engineeringLiteralReview } from './engineeringLiteralReview';
import { hasVerifiedImageSupplement } from '../ocrImageSupplementEvidence';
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
  resolveRegionSegmentation,
  selectBestRecognitionPass,
  shouldTriggerMultiPass,
  TESSERACT_PSM,
} from './tesseractPsmStrategy';
import {
  applyEngineeringDictionaryToTesseractData,
} from './engineeringDictionary';
import { structureRecognizedOcrPage } from '../layout/ocrRecognizedStructure';
import { prepareOcrDeskew } from '../preprocessing/ocrDeskewClient';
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
  detectTables?: boolean;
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
  rasterRuleEvidence?:RasterRuleEvidence;
  rasterFractionReviews?:RasterFractionReview[];
  rasterFractionRegionCount?:number;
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
  symbols?: TesseractTextNode[];
  baseline?: TesseractBbox;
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

interface TesseractRectangle {
  left: number;
  top: number;
  width: number;
  height: number;
}

function recognitionConfidencePercent(words: readonly TesseractTextNode[]): number {
  return averageConfidence(words.map((word) => normalizeTesseractConfidence(word.confidence))) * 100;
}

function weakTextBlock(data: TesseractRecognizeData, page: OcrEnginePageInput) {
  if (!page.rasterWidth || !page.rasterHeight) return undefined;
  let best: { index: number; rectangle: TesseractRectangle; words: TesseractTextNode[]; confidence: number; score: number } | undefined;
  for (const [index, block] of (data.blocks ?? []).entries()) {
    const { x0, y0, x1, y1 } = block.bbox ?? {};
    if (x0 === undefined || y0 === undefined || x1 === undefined || y1 === undefined) continue;
    if (![x0, y0, x1, y1].every(Number.isFinite)) continue;
    const left = Math.max(0, Math.floor(x0));
    const top = Math.max(0, Math.floor(y0));
    const width = Math.min(page.rasterWidth, Math.ceil(x1)) - left;
    const height = Math.min(page.rasterHeight, Math.ceil(y1)) - top;
    if (width < 20 || height < 10 || width * height > page.rasterWidth * page.rasterHeight * 0.15) continue;
    const words = collectTesseractWords({ blocks: [block] });
    if (words.length < 4) continue;
    const confidence = recognitionConfidencePercent(words);
    if (confidence >= 60) continue;
    const score = (60 - confidence) * words.length;
    if (!best || score > best.score) best = { index, rectangle: { left, top, width, height }, words, confidence, score };
  }
  return best;
}

function replaceWeakTextBlock(
  primary: TesseractRecognizeData,
  fallback: TesseractRecognizeData,
  selected: NonNullable<ReturnType<typeof weakTextBlock>>,
): TesseractRecognizeData {
  const fallbackWords = collectTesseractWords(fallback);
  if (!fallback.blocks?.length || fallbackWords.length < Math.ceil(selected.words.length * 0.75)
    || fallbackWords.length > selected.words.length * 2) return primary;
  const { left, top, width, height } = selected.rectangle;
  const outsideRegion = fallbackWords.some(({ bbox }) => {
    if (!bbox || bbox.x0 === undefined || bbox.x1 === undefined || bbox.y0 === undefined || bbox.y1 === undefined) return true;
    const x = (bbox.x0 + bbox.x1) / 2;
    const y = (bbox.y0 + bbox.y1) / 2;
    return !(x >= left && x < left + width && y >= top && y < top + height);
  });
  if (outsideRegion||!preservesRecognitionEvidence(selected.words,fallbackWords)) return primary;
  const confidence = recognitionConfidencePercent(fallbackWords);
  if (confidence <= selected.confidence) return primary;
  const best = selectBestRecognitionPass(
    { wordsCount: selected.words.length, averageConfidence: selected.confidence },
    { wordsCount: fallbackWords.length, averageConfidence: confidence },
  );
  if (best !== 'B') return primary;

  const blocks = [...(primary.blocks ?? [])];
  blocks.splice(selected.index, 1, ...fallback.blocks);
  const text = blocks.map((block) => block.text ?? collectTesseractLines({ blocks: [block] })
    .map((line) => line.text).filter(Boolean).join('\n')).join('\n\n');
  return { ...primary, words: undefined, lines: undefined, paragraphs: undefined, blocks, text };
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
        for (const sourcePage of input.pages) {
          throwIfAborted(input.abortSignal, `OCR page ${sourcePage.pageIndex + 1}`);
          if (pooledStartupError) {
            pages.push(createFailedTesseractPageResult({
              page: sourcePage, language, message: getTesseractErrorMessage(pooledStartupError),
            }));
            continue;
          }
          const page = input.profile.deskew
            ? await prepareOcrDeskew(sourcePage, input.abortSignal)
            : sourcePage;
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
              detectTables: input.profile.detectTables,
              userPreferredPsm:resolveRegionSegmentation(input.profile.regionSegmentation,Boolean(sourcePage.region)),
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
            const recognizedPage=tesseractDataToOcrPageResult({
                data,
                page,
                language,
                detectTables: input.profile.detectTables,
                minTableRows: input.profile.id === 'clean-scan' ? 3 : undefined,
                reviewEngineeringLiterals: input.profile.id==='table-heavy'||input.profile.domainLexicon==='engineering'||(input.profile.domainLexicon===undefined&&input.profile.id==='engineering-drawing'),
              });
            pages.push(await acquireRasterFigures(recognizedPage,page,input.abortSignal));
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
  minTableRows?: number;
  reviewEngineeringLiterals?:boolean;
}): OcrPageResult {
  const measured = Boolean(input.page.pixelToPdfTransform);
  const recognizedNodes = collectTesseractWords(input.data, !measured);
  const unlocatedText=measured?recognizedNodes.filter(node=>!completeTesseractBox(node.bbox)).map(node=>sanitizeOcrText(node.text??'')).filter(Boolean):[];
  const wordNodes = measured?recognizedNodes.filter(node=>completeTesseractBox(node.bbox)):recognizedNodes;
  const lineNodes = collectTesseractLines(input.data);
  const blockNodes = collectTesseractBlocks(input.data);
  const sourceLineByWord = indexTesseractParents(lineNodes, (line) => line.words ?? []);
  const sourceBlockByLine = indexTesseractParents(blockNodes, (block) =>
    collectTesseractLines({ blocks: [block] }));
  const sourceBlockByWord = indexTesseractParents(blockNodes, (block) =>
    collectTesseractWords({ blocks: [block] }));
  const blockIndexesByLine = lineNodes.map((line) =>
    resolveTesseractParent(line, blockNodes, sourceBlockByLine));

  const words = wordNodes.map((node, index) => {
    const lineIndex = resolveTesseractParent(node, lineNodes, sourceLineByWord);
    const blockIndex = sourceBlockByWord.get(node)
      ?? (lineIndex === undefined ? undefined : blockIndexesByLine[lineIndex])
      ?? resolveTesseractParent(node, blockNodes, sourceBlockByWord);
    return tesseractNodeToOcrWord({
      node,
      index,
      page: input.page,
      lineId: tesseractParentId('line', input.page.pageIndex, lineIndex),
      blockId: tesseractParentId('block', input.page.pageIndex, blockIndex),
    });
  });

  const lines = lineNodes.length > 0
    ? lineNodes.flatMap((node, index) => {
        const lineId=tesseractParentId('line',input.page.pageIndex,index);
        if(measured&&!completeTesseractBox(node.bbox)&&!words.some(word=>word.lineId===lineId))return [];
        return [tesseractNodeToOcrLine({
          node,
          index,
          page: input.page,
          words,
          blockId: tesseractParentId('block', input.page.pageIndex, blockIndexesByLine[index]),
        })];
      })
    : synthesizeLinesFromWords({
        page: input.page,
        words,
      });

  const rawBlocks = blockNodes.length > 0
    ? blockNodes.flatMap((node, index) => {
        const blockId=tesseractParentId('block',input.page.pageIndex,index);
        if(measured&&!completeTesseractBox(node.bbox)&&!words.some(word=>word.blockId===blockId)&&!lines.some(line=>line.blockId===blockId))return [];
        return [tesseractNodeToOcrBlock({
          node,
          index,
          page: input.page,
          lines,
          words,
        })];
      })
    : measured&&!lines.length&&!words.length?[]:synthesizeBlocksFromLines({
        page: input.page,
        lines,
        words,
        fallbackText: input.data.text ?? '',
        fallbackConfidence: normalizeTesseractConfidence(input.data.confidence),
      });

  const viewportTransform = cloneOcrAffineTransform(input.page.viewportTransform);
  const blocks = structureRecognizedOcrPage({
    pageIndex: input.page.pageIndex, width: input.page.width, height: input.page.height,
    words, lines,
    ruledTables:input.detectTables===false?undefined:rasterRuledTables(input.page,words,input.data.rasterRuleEvidence),
    blocks: input.page.region ? rawBlocks.filter((block) => block.text?.trim()) : rawBlocks,
    detectTables: input.detectTables ?? true, minTableRows: input.minTableRows,
    viewportTransform: input.page.pixelToPdfTransform ? viewportTransform : undefined,
  });

  // Some OCR outputs contain only plain text, not a word hierarchy. Retain
  // it only when none of the recognition could be tied to measured geometry.
  const hasBlockReading=blocks.some(b=>b.text?.trim()||b.latex?.trim()||b.rows?.some(row=>row.cells.some(cell=>cell.text.trim())));
  // The presence of a measured empty grid is not evidence of recognized text.
  if (measured && !words.length && !lines.length && !hasBlockReading && !unlocatedText.length) {
    unlocatedText.push(...(input.data.text ?? '').split(/\r?\n/).map(sanitizeOcrText).filter(Boolean));
  }

  // An image-only supplement can legitimately produce no OCR text.
  // This is a completed recognition attempt, not proof of absence of text.
  const emptySupplement=hasVerifiedImageSupplement(input.page.nativePageResult)&&
    !!input.page.pixelToPdfTransform&&typeof input.data.text==='string'&&
    !input.data.text.trim()&&!unlocatedText.length&&!words.some(w=>w.text.trim())&&
    !lines.some(l=>l.text.trim())&&!blocks.some(b=>b.text?.trim()||b.latex?.trim()||b.rows?.some(row=>row.cells.some(cell=>cell.text.trim())));
  return restoreScanGeometry({
    pageIndex: input.page.pageIndex,
    // Reaching this converter means recognition ran. An empty selected
    // rectangle is a completed crop, unlike an unverified whole scan page.
    status: unlocatedText.length?'partial':input.page.region || emptySupplement || words.length > 0 || lines.length > 0 || hasBlockReading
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
    ...(unlocatedText.length?{unlocatedText}:{}),
    lines,
    blocks,
    rasterNumericFractions:cloneNumericFractionEvidence((input.data.rasterFractionReviews??[]).flatMap(review=>{
      const owner=fractionLineOwner(lines,input.page.pageIndex,review.sourceIndex,review.sourceText,sanitizeOcrText);return owner?[{...review,sourceText:owner.text,lineId:owner.id,wordIds:owner.wordIds}]:[];
    })),
    diagnostics: [...(input.data.rasterFractionReviews??[]).map(review=>{
      const owner=fractionLineOwner(lines,input.page.pageIndex,review.sourceIndex,review.sourceText,sanitizeOcrText);
      const {numerator,denominator}=review.readings;
      return {level:'warning' as const,code:'OCR_ENGINEERING_LITERAL_REVIEW' as const,pageIndex:input.page.pageIndex,...(owner?{targetId:owner.id}:{}),message:'Measured fraction rule; independent operand OCR: numerator “'+numerator.text+'” ('+Math.round(numerator.confidence)+'%), denominator “'+denominator.text+'” ('+Math.round(denominator.confidence)+'%). Original equation reading “'+review.sourceText+'” retained. Inspect source; vector and Greek glyph identities are not verified.'};
    }),...((input.data.rasterFractionRegionCount??0)>(input.data.rasterFractionReviews?.length??0)?[{level:'warning' as const,code:'OCR_ENGINEERING_LITERAL_REVIEW' as const,pageIndex:input.page.pageIndex,message:(input.data.rasterFractionRegionCount!- (input.data.rasterFractionReviews?.length??0))+' additional measured fraction region(s) not reread in this optional pass; original OCR retained.'}]:[]),...(input.reviewEngineeringLiterals?engineeringLiteralReview(words,input.page.pageIndex):[]),...(unlocatedText.length?[{level:'warning' as const,code:'INVALID_OCR_RESULT' as const,pageIndex:input.page.pageIndex,message:unlocatedText.length+' recognized text fragment(s) have no measured position; retained as unlocated text.'}]:emptySupplement?[{level:'warning' as const,code:'OCR_MIXED_IMAGE_NO_TEXT' as const,pageIndex:input.page.pageIndex,message:'OCR completed on measured image regions but found no text. Image appearances and native text remain available; inspect the source if image text is expected.'}]:[])],
    ...(input.page.scanOrientationWarning?{warnings:[input.page.scanOrientationWarning]}:{}),
    pageNumber: input.page.pageIndex + 1,
  },input.page.scanBoundaryCorrection);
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
      detectTables,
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
          mixedImageSupplement:page.nativePageResult?.pageType==='mixed',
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
        const avgConf = recognitionConfidencePercent(words);

        const isMultiPassActive = multiPass ?? (
          isRegionCrop
          || profileId === 'engineering-drawing'
          || profileId === 'low-quality-scan'
        );
        const separated=isMultiPassActive&&!userPreferredPsm&&hasSeparatedRecognitionLanes(words);
        const layoutRetry=separated&&(primaryPsm===TESSERACT_PSM.AUTO||primaryPsm===TESSERACT_PSM.SPARSE_TEXT);
        const selected = isMultiPassActive && !layoutRetry && !isRegionCrop && !userPreferredPsm && profileId !== 'engineering-drawing'
          ? weakTextBlock(data, page)
          : undefined;

        if (
          isMultiPassActive
          && (selected || layoutRetry || shouldTriggerMultiPass({
            wordsCount: words.length,
            averageConfidence: avgConf,
            primaryPsm,
            multiPassEnabled: true,
          }))
        ) {
          try {
            const fallbackPsm = selected ? (hasSeparatedRecognitionLanes(selected.words)?TESSERACT_PSM.SPARSE_TEXT:TESSERACT_PSM.SINGLE_BLOCK)
              : userPreferredPsm ?? (layoutRetry?determineFallbackPsm(primaryPsm,false):determineFallbackPsm(primaryPsm,isRegionCrop));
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
              worker.recognize(image, selected ? { rectangle: selected.rectangle } : {}, { blocks: true }),
              signal,
              'run Tesseract fallback recognition',
              () => { void terminateOnce(); },
            );

            const fallbackData = fallbackResult.data;
            if (selected) {
              data = replaceWeakTextBlock(data, fallbackData, selected);
            } else {
              const fallbackWords = collectTesseractWords(fallbackData);
              const fallbackAvgConf = recognitionConfidencePercent(fallbackWords);

              const best = selectBestRecognitionPass(
                { wordsCount: words.length, averageConfidence: avgConf, text: data.text },
                { wordsCount: fallbackWords.length, averageConfidence: fallbackAvgConf, text: fallbackData.text },
              );

              if (best === 'B' && preservesRecognitionEvidence(words,fallbackWords)) {
                data = fallbackData;
              }
            }
          } catch (fallbackError) {
            if (isOperationCancelledError(fallbackError)) throw fallbackError;
            // Keep a usable primary pass, but don't report a verified empty
            // crop when its empty primary pass could not be followed up.
            if (isRegionCrop && words.length === 0 && !data.text?.trim()) throw fallbackError;
          }
        }

        // User-selectable table-heavy multi-pass profile: a corroborated printed
        // grid warrants rule-only raster recovery even when initial OCR confidence is high.
        const retryRules=isMultiPassActive&&profileId==='table-heavy'&&!userPreferredPsm;
        // Geometry is part of the user's table-detection choice. Recognition
        // retries remain restricted to the existing table-heavy multi-pass profile.
        if(!isRegionCrop&&(detectTables===true||(detectTables===undefined&&retryRules))){
          data=await recoverStraightRulePass({page,data,worker,signal,preserveSpaces:shouldPreserveSpaces,collectWords:collectTesseractWords,confidence:recognitionConfidencePercent,allowRecognitionRetry:retryRules});
        }
        // Source-backed operand recovery is advisory and uses the existing
        // optional multi-pass budget. Region and mixed image work remains unchanged.
        if(retryRules&&!isRegionCrop&&!page.region&&page.nativePageResult?.pageType!=='mixed'&&!hasVerifiedImageSupplement(page.nativePageResult)){
          data=await recoverRasterFractionReview({page,data,worker,signal,preserveSpaces:shouldPreserveSpaces,lines:collectTesseractLines(data)});
        }
        if (domainLexicon === 'engineering' || (domainLexicon === undefined && profileId === 'engineering-drawing')) {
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
      reject(new Error(`Could not start the OCR engine. Reload DocPlane if retrying does not help.${detail ? ` (${detail})` : ''}`));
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
  includePlainTextFallback = true,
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

  return includePlainTextFallback && data.text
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
  const engineeringScriptAlternative=input.page.pixelToPdfTransform?inferEngineeringScripts(text,input.node.symbols):undefined;
  const rasterEvidence=captureRasterWordEvidence(input.node.text??'',input.node.symbols,input.page.pixelToPdfTransform);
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
    ...(engineeringScriptAlternative?{engineeringScriptAlternative}:{}),
    ...(rasterEvidence?{rasterEvidence}:{}),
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
  blockId?: string;
}): OcrLine {
  const id = `tess-line-${input.page.pageIndex}-${input.index + 1}`;
  const text = sanitizeOcrText(input.node.text ?? '');
  const lineWords = input.words.filter((word) => word.lineId === id);
  const rasterBaseline=captureRasterLineBaseline(input.node.baseline,input.page.pixelToPdfTransform);
  const bbox = tesseractBboxToPdfRect(
    input.node.bbox,
    input.page,
    unionRectsOrFallback(
      lineWords.map((word) => word.bbox),
      createFallbackLineRect(input.index, input.page),
    ),
  );

  return {
    id,
    pageIndex: input.page.pageIndex,
    text,
    confidence: normalizeTesseractConfidence(input.node.confidence),
    bbox,
    wordIds: lineWords.map((word) => word.id),
    ...(rasterBaseline?{rasterBaseline}:{}),
    blockId: input.blockId,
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
  const blockLines = input.lines.filter((line) => line.blockId === id);
  const blockWords = input.words.filter((word) => word.blockId === id);
  const bbox = tesseractBboxToPdfRect(
    input.node.bbox,
    input.page,
    unionRectsOrFallback(
      [...blockLines.map((line) => line.bbox), ...blockWords.map((word) => word.bbox)],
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
    lineIds: blockLines.map((line) => line.id),
    wordIds: blockWords.map((word) => word.id),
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
      blockId: ordered.find((word) => word.blockId)?.blockId,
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

function indexTesseractParents(
  parents: TesseractTextNode[],
  childrenOf: (parent: TesseractTextNode) => TesseractTextNode[],
): Map<TesseractTextNode, number> {
  const owners = new Map<TesseractTextNode, number>();
  for (const [index, parent] of parents.entries()) {
    for (const child of childrenOf(parent)) {
      if (!owners.has(child)) owners.set(child, index);
    }
  }
  return owners;
}

function resolveTesseractParent(
  node: TesseractTextNode,
  parents: TesseractTextNode[],
  sourceOwners: ReadonlyMap<TesseractTextNode, number>,
): number | undefined {
  const sourceOwner = sourceOwners.get(node);
  if (sourceOwner !== undefined) return sourceOwner;

  const child = node.bbox;
  if (completeTesseractBox(child)) {
    let hasParentGeometry = false;
    let bestIndex: number | undefined;
    let bestOverlap = 0;
    let bestDistance = Infinity;
    for (const [index, { bbox }] of parents.entries()) {
      if (!completeTesseractBox(bbox)) continue;
      hasParentGeometry = true;
      const width = Math.min(child.x1, bbox.x1) - Math.max(child.x0, bbox.x0);
      const height = Math.min(child.y1, bbox.y1) - Math.max(child.y0, bbox.y0);
      if (width <= 0 || height <= 0) continue;
      const overlap = width * height;
      const distance = (child.x0 + child.x1 - bbox.x0 - bbox.x1) ** 2
        + (child.y0 + child.y1 - bbox.y0 - bbox.y1) ** 2;
      if (overlap < bestOverlap || (overlap === bestOverlap && distance >= bestDistance)) continue;
      bestOverlap = overlap;
      bestDistance = distance;
      bestIndex = index;
    }
    if (hasParentGeometry) return bestIndex;
  }

  const text = node.text;
  if (!text) return undefined;
  let match: number | undefined;
  for (const [index, parent] of parents.entries()) {
    if (!parent.text?.includes(text)) continue;
    if (match !== undefined) return undefined;
    match = index;
  }
  return match;
}

function completeTesseractBox(box: TesseractBbox | undefined): box is Required<TesseractBbox> {
  return box?.x0 !== undefined && box.y0 !== undefined && box.x1 !== undefined && box.y1 !== undefined
    && [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)
    && box.x1 > box.x0 && box.y1 > box.y0;
}

function tesseractParentId(kind: 'line' | 'block', pageIndex: number, index?: number): string | undefined {
  return index === undefined ? undefined : `tess-${kind}-${pageIndex}-${index + 1}`;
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
  // Canonical Unicode composition preserves superscripts, subscripts and
  // compatibility symbols; search normalization is deliberately separate.
  return result.normalize('NFC').replace(/\s+/g, ' ').trim();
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
