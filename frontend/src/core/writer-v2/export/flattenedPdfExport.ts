import { recoverWriterTableDataForLayout } from '../table-pro/writerTableStructureActions';
import { fitFrameTracks } from '../../../../packages/table-pro/src/fixed-frame.js';
import { layoutWriterCellText, resolvedWriterRuns } from '../table-pro/writerTableRichText';
import type { TextRun } from '../../../../packages/table-pro/src/content.js';
import { buildWriterTableVisualModel } from '../table-pro/writerTableVisualStyles';
import { allocateRecoveringTableRegion, getWriterTableFlowGroups } from './writerTableFlowAllocator';
import { allocateApprovedWriterFlowFrames, allocateWriterFlowFrames, type FlowFrame, type FlowMeasuredBlock } from './writerFlowAllocator';
import { flowDisplayMatrix, readPdfFlowPageBasis, sameFlowBasis, transformFlowRect, type PdfFlowPageBasis } from './pdfFlowPageBasis';
import { WRITER_HEADER_RULE_Y, normalizeWriterRunningHeader } from '../writerRunningHeader';
import { resolveWriterTab, writerDecimalAnchor, type WriterTabLeader, type WriterTabStop } from '../editor/writerTabStops';
import { PdfSmallCapsFonts, smallCapsParts } from './pdfSmallCaps';
import { cssColorToDocxHex } from './docx/docxUnits';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { pickStandard14Font } from './fontFamilyResolver';
import {fontCoversText,compatibleFontKey,embedCompatiblePdfFont,resolveWriterCatalogFont} from './compatiblePdfFont';
import { WRITER_HEADING_SIZE, WRITER_HEADING_SPACING, WRITER_PARAGRAPH_SPACING } from '../editor/writerHeadingTypography';
import { loadArchivalFontkit } from '@/core/pdfa/lazyFontkit';
import type { ArchivalFontAssetKey } from '@/core/pdfa/assets/archivalFontBundle';
import type {
  PdfPoint,
  PdfRect,
  WriterElementV2,
  WriterDocumentMetaV2,
  WriterTableBorder,
  WriterTableCell,
  WriterTableCellStyle,
  WriterTableColumn,
  WriterTableData,
} from '../types';
import type { WriterAssetRecordV2 } from '../persistence/indexedDbWriterStore';
import {
  editorStateToPdfBlocks,
  type PdfBlock,
  type PdfInlineText,
  type PdfTextStyle,
} from './richTextRenderer';

type PDFPageT = import('pdf-lib').PDFPage;
type PDFFontT = import('pdf-lib').PDFFont;
type PDFDocumentT = import('pdf-lib').PDFDocument;
type PdfLibNs = Awaited<ReturnType<typeof pdfLib>>;

// ─────────────────────────────────────────────
// Lazily-loaded pdf-lib namespace, populated once by exportFlattenedWriterPdf()
// before any drawing happens — every helper below runs only after that
// resolves, so the synchronous `rgb()` wrapper is always safe to call.
// ─────────────────────────────────────────────
let pdfLibCache: PdfLibNs | null = null;

function lib(): PdfLibNs {
  if (!pdfLibCache) {
    throw new Error('pdf-lib not loaded yet — exportFlattenedWriterPdf() must load it first');
  }
  return pdfLibCache;
}

async function ensurePdfLibLoaded(): Promise<PdfLibNs> {
  if (!pdfLibCache) {
    pdfLibCache = await pdfLib();
  }
  return pdfLibCache;
}

function rgb(r: number, g: number, b: number) {
  return lib().rgb(r, g, b);
}

export interface FlattenWriterExportInput {
  pdfBytes: Uint8Array;
  elements: WriterElementV2[];
  assets?: WriterAssetRecordV2[];
  archivalFontMode?: boolean;
}

export interface FlattenWriterExportResult {
  bytes: Uint8Array;
  pageCount: number;
  flattenedElementCount: number;
  embeddedAssetCount: number;
  warnings?:string[];
}

interface PendingLinkAnnotation {
  page: PDFPageT;
  x: number;
  y: number;
  width: number;
  height: number;
  url: string;
}

interface DrawContext {
  doc: PDFDocumentT;
  page: PDFPageT;
  /** Lazily-populated cache: StandardFonts enum value or archival key → embedded PDFFontT. */
  fontCache: Map<string, PDFFontT>;
  smallCapsFonts: PdfSmallCapsFonts;
  archivalFontMode?: boolean;
  /** Fallback element-level font family (from element.style.fontFamily). */
  elementFontFamily: string | undefined;
  elementTextColor: string | undefined;
  assetsById: Map<string, WriterAssetRecordV2>;
  embeddedAssetIds: Set<string>;
  pendingLinks: PendingLinkAnnotation[];
  elementEmbeddedAssetIds: Set<string>;
  measuring?: boolean;
  fontWarnings?:Set<string>;
  flow?: ReadonlyMap<PdfBlock, FlowBlockSlice>;
}

const DEFAULT_FONT_SIZE = 11;

export async function exportFlattenedWriterPdf(
  input: FlattenWriterExportInput,
): Promise<FlattenWriterExportResult> {
  const { PDFDocument } = await ensurePdfLibLoaded();
  const doc = await PDFDocument.load(input.pdfBytes);
  const counts = await flattenWriterElementsIntoDocument(doc, input);

  return {
    bytes: await doc.save(),
    ...counts,
  };
}

/**
 * Draws the Writer overlay into an already-loaded document in place. Used by
 * the editable round-trip export, which appends the result as an incremental
 * update instead of rewriting the whole source PDF.
 */
export async function flattenWriterElementsIntoDocument(
  doc: PDFDocumentT,
  input: Pick<FlattenWriterExportInput, 'elements' | 'assets' | 'archivalFontMode'>,
): Promise<Omit<FlattenWriterExportResult, 'bytes'>> {
  const pdf = await ensurePdfLibLoaded();

  if (input.archivalFontMode) {
    doc.registerFontkit(await loadArchivalFontkit());
  }

  // Shared font cache — variants are embedded on first use, reused after.
  const fontCache = new Map<string, PDFFontT>();
  const fontWarnings=new Set<string>();
  const smallCapsFonts = new PdfSmallCapsFonts(pdf);

  const pages = doc.getPages();
  const assets = input.assets ?? [];
  const embeddedAssetIds = new Set<string>();
  const pendingLinks: PendingLinkAnnotation[] = [];

  const elements = input.elements
    .filter((element) => !element.hidden)
    .slice()
    .sort((a, b) => a.style.zIndex - b.style.zIndex);

  const plans = await planExistingPdfWriterFlows(doc,input.elements,input.archivalFontMode);
  const flowById=new Map(plans.map(plan=>[plan.story.id,plan]));
  for(const plan of plans){
    if(plan.unplacedRows)throw new Error(pdfFlowTableOverflowMessage(plan.unplacedRows));
    if(plan.remainingLines)throw new Error(pdfFlowOverflowMessage(plan.remainingLines));
    for(const warning of plan.warnings??[])fontWarnings.add(warning);
  }
  for (const element of elements) {
    const overlayFlow=flowById.get(element.id);
    if (overlayFlow) {
      await drawExistingPdfWriterFlow(doc, overlayFlow, false, input.archivalFontMode,fontWarnings);
      continue;
    }
    const page = pages[element.pageIndex];

    if (!page) continue;

    await drawWriterElement({
      doc,
      page,
      fontCache,
      fontWarnings,
      smallCapsFonts,
      archivalFontMode: input.archivalFontMode,
      elementFontFamily: element.style.fontFamily,
      elementTextColor: element.style.textColor,
      assetsById: new Map(assets.filter(asset => asset.documentFingerprint === element.documentFingerprint).map(asset => [asset.id, asset])),
      embeddedAssetIds,
      pendingLinks,
      elementEmbeddedAssetIds: new Set(),
    }, element);
  }

  await smallCapsFonts.finalize(doc);

  // Emit PDF URI link annotations collected during drawing.
  for (const link of pendingLinks) {
    registerLinkAnnotation(doc, link, input.archivalFontMode);
  }

  return {
    pageCount: doc.getPageCount(),
    flattenedElementCount: elements.length,
    embeddedAssetCount: embeddedAssetIds.size,
    ...(fontWarnings.size?{warnings:[...fontWarnings]}:{}),
  };
}

async function drawWriterElement(
  context: DrawContext,
  element: WriterElementV2,
): Promise<void> {
  const rect = normalizeRect(element.rect);

  if (element.type === 'imageBox') {
    await drawImageBox(context, element, rect);
    return;
  }

  if (element.type === 'tableBox') {
    await drawTableBox(context, element, rect);
    return;
  }

  if (element.type === 'textCallout') {
    drawCalloutLeader(context.page, element, rect);
  }

  drawBoxBackground(context.page, element, rect);

  const padding = element.style.padding ?? 8;
  const blocks = editorStateToPdfBlocks(element.editorStateJson, element.plainText ?? '', { strict: true });

  const fontSize = element.style.fontSize ?? DEFAULT_FONT_SIZE;
  const startY = rect.y + rect.height - padding;
  const remainingY = await drawRichBlocks(context, blocks, rect, padding, fontSize, startY);

  // Draw any standalone attached assets that weren't embedded in rich text blocks
  const assetIds = [
    ...(element.imageAssetId ? [element.imageAssetId] : []),
    ...(element.assetIds ?? []),
  ];
  let imageY = remainingY;
  for (const assetId of new Set(assetIds)) {
    if (context.elementEmbeddedAssetIds.has(assetId)) continue;
    const asset = context.assetsById.get(assetId);
    if (!asset || asset.documentFingerprint !== element.documentFingerprint) throw new Error(`Missing or foreign Writer image asset: ${assetId}`);
    const imageBytes = dataUrlToBytes(asset.dataUrl);
    if (!/^data:image\/(?:png|jpe?g);base64,/i.test(asset.dataUrl)) throw new Error('Writer image asset has an unsupported format.');
    const isPng = /^data:image\/png;/i.test(asset.dataUrl);
    const image = isPng
      ? await context.doc.embedPng(imageBytes)
      : await context.doc.embedJpg(imageBytes);

    const maxWidth = Math.max(1, rect.width - padding * 2);
    const maxHeight = imageY - rect.y - padding;
    if (maxHeight <= 0) throw new Error('Writer attached image does not fit in its box.');
    const scale = Math.min(maxWidth / image.width, maxHeight / image.height, 1);
    const width = image.width * scale;
    const height = image.height * scale;

    context.page.drawImage(image, {
      x: rect.x + padding,
      y: imageY - height,
      width,
      height,
    });

    imageY -= height + 4;
    context.embeddedAssetIds.add(asset.id);
    context.elementEmbeddedAssetIds.add(asset.id);
  }
}

async function drawImageBox(
  context: DrawContext,
  element: WriterElementV2,
  rect: PdfRect,
): Promise<void> {
  drawBoxBackground(context.page, element, rect);

  const assetId = element.imageAssetId ?? element.assetIds?.[0];

  if (!assetId) throw new Error('Writer image box has no asset.');

  const asset = context.assetsById.get(assetId);

  if (!asset || asset.documentFingerprint !== element.documentFingerprint || !/^data:image\/(?:png|jpe?g);base64,/i.test(asset.dataUrl)) {
    throw new Error('Writer image box has a missing or foreign asset.');
  }

  const imageBytes = dataUrlToBytes(asset.dataUrl);
  const image = /^data:image\/png;/i.test(asset.dataUrl)
    ? await context.doc.embedPng(imageBytes)
    : await context.doc.embedJpg(imageBytes);

  const padding = element.style.padding ?? 0;
  const maxWidth = Math.max(1, rect.width - padding * 2);
  const maxHeight = Math.max(1, rect.height - padding * 2);
  const scale = Math.min(maxWidth / image.width, maxHeight / image.height, 1);
  const width = image.width * scale;
  const height = image.height * scale;

  context.page.drawImage(image, {
    x: rect.x + padding + (maxWidth - width) / 2,
    y: rect.y + padding + (maxHeight - height) / 2,
    width,
    height,
    opacity: clamp(element.style.opacity ?? 1, 0, 1),
  });

  context.embeddedAssetIds.add(asset.id);
}

async function drawTableBox(
  context: DrawContext,
  element: WriterElementV2,
  rect: PdfRect,
): Promise<void> {
  drawBoxBackground(context.page, element, rect);

  const model = buildWriterTableVisualModel({ element, width: rect.width, height: rect.height });
  if (!model) return;
  for (const cell of [...model.headerCells, ...model.bodyCells]) {
    await drawStyledTableCell(context, {
      rect: {
        x: rect.x + cell.x,
        y: rect.y + rect.height - cell.y - cell.height,
        width: cell.width, height: cell.height,
      },
      text: cell.text, runs: cell.runs, style: cell.style, fitFrame: true,
      fallbackPadding: element.style.padding ?? 4,
      fallbackFontSize: element.style.fontSize ?? 9,
    });
  }
}

function drawBoxBackground(
  page: PDFPageT,
  element: WriterElementV2,
  rect: PdfRect,
): void {
  const background = parseCssColor(element.style.backgroundColor, {
    r: 1,
    g: 1,
    b: 1,
  });
  const border = parseCssColor(element.style.borderColor, {
    r: 0.15,
    g: 0.39,
    b: 0.92,
  });

  if ((element.style.opacity ?? 1) > 0 && element.style.backgroundColor !== 'transparent') {
    page.drawRectangle({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      color: rgb(background.r, background.g, background.b),
      opacity: clamp(element.style.opacity ?? 1, 0, 1),
    });
  }

  const borderWidth = element.style.borderWidth ?? 1;

  if (borderWidth > 0 && element.style.borderColor !== 'transparent') {
    page.drawRectangle({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      borderColor: rgb(border.r, border.g, border.b),
      borderWidth,
    });
  }
}

/**
 * Resolve and (if needed) embed the correct Standard-14 font for a text run.
 * Family resolution order: run-level fontFamily → element-level fontFamily → Helvetica.
 * Bold / italic variants are selected within the resolved family.
 */
async function getFontForStyle(
  context: DrawContext,
  style: PdfTextStyle,
  smallCapsAlias = false,
  text = '',
): Promise<PDFFontT> {
  if (context.archivalFontMode) {
    const archivalKey: ArchivalFontAssetKey =
      style.bold && style.italic
        ? 'sansBoldItalic'
        : style.bold
        ? 'sansBold'
        : style.italic
        ? 'sansItalic'
        : 'sansRegular';
    const cacheKey = `archival:${archivalKey}${smallCapsAlias ? ":smallCaps" : ""}`;
    const cached = context.fontCache.get(cacheKey);
    if (cached) return cached;

    const { loadArchivalFontAsset } = await import('@/core/pdfa/assets/archivalFontBundle');
    const embedded = await context.doc.embedFont(loadArchivalFontAsset(archivalKey), {
      subset: true,
      ...(smallCapsAlias ? { features: { liga: false, clig: false } } : {}),
    });
    context.fontCache.set(cacheKey, embedded);
    return embedded;
  }

  const family = style.fontFamily ?? context.elementFontFamily;
  const variant = await pickStandard14Font(family, !!style.bold, !!style.italic);
  const selectedCatalogFont=await resolveWriterCatalogFont(context.doc,family,!!style.bold,!!style.italic,text,variant,false);
  if(selectedCatalogFont)return selectedCatalogFont.font;


  const key = smallCapsAlias ? `${variant}:smallCaps` : variant;
  let embedded=context.fontCache.get(key);
  if(!embedded){embedded=await context.doc.embedFont(variant);context.fontCache.set(key,embedded);}
  if(!text||fontCoversText(embedded,text))return embedded;
  const shared=await resolveWriterCatalogFont(context.doc,family,!!style.bold,!!style.italic,text,variant,true);
  if(shared){
    context.fontWarnings?.add('Bundled '+shared.family.label+' ('+shared.style+') substituted for '+(family??variant)+' to preserve Unicode characters.');
    return shared.font;
  }
  const compatible=compatibleFontKey(variant,!!style.bold,!!style.italic);
  const fallbackKey='compatible:'+compatible+(smallCapsAlias?':smallCaps':'');
  let fallback=context.fontCache.get(fallbackKey);
  if(!fallback){fallback=await embedCompatiblePdfFont(context.doc,compatible,smallCapsAlias);context.fontCache.set(fallbackKey,fallback);}
  if(!fontCoversText(fallback,text))throw new Error('Writer PDF font cannot encode this text. Save the editable project to preserve it; PDF export needs a font with the required glyphs.');
  context.fontWarnings?.add('Compatible embedded font substituted for '+variant+' to preserve Unicode characters.');
  return fallback;
}

function measureText(font: PDFFontT, text: string, size: number): number {
  try { return font.widthOfTextAtSize(text, size); }
  catch { throw new Error('Writer PDF font cannot encode this text. Save the editable project to preserve it; PDF export needs a font with the required glyphs.'); }
}

function measureStyledRun(font: PDFFontT, part: StyledWord, size: number): number {
  if (part.tabAdvance !== undefined) return part.tabAdvance;
  const spacing = part.style.letterSpacing ?? 0;
  if (part.style.smallCaps) {
    return smallCapsParts(font, part.text).reduce((width, run) => width + measureCapsPart(font, run, size, spacing), 0);
  }
  return spacing ? measureTrackedText(font, part.text, size, spacing) : measureText(font, part.text, size);
}

function measureTrackedText(font: PDFFontT, text: string, size: number, spacing: number): number {
  return [...text].reduce((width, char) => width + measureText(font, char, size) + spacing, 0);
}

function measureCapsPart(font: PDFFontT, run: ReturnType<typeof smallCapsParts>[number], size: number, spacing: number): number {
  if (run.scale === 1 && !spacing) return measureText(font, run.visible, size);
  // The alias draws exact character codes, without pair kerning.
  return measureTrackedText(font, run.visible, size * run.scale, spacing);
}

async function drawStyledRun(
  context: DrawContext,
  font: PDFFontT,
  part: StyledWord,
  x: number,
  y: number,
  size: number,
  color: import('pdf-lib').Color,
): Promise<void> {
  if (context.measuring) return;
  if (part.tabAdvance !== undefined) {
    if (part.tabLeader && part.tabLeader !== 'none' && part.tabAdvance > 0.5) {
      const leaderY = y + (part.tabLeader === 'middleDot' ? size * .23 : -.75);
      context.page.drawLine({
        start: { x, y: leaderY }, end: { x: x + part.tabAdvance, y: leaderY }, color, thickness: .65,
        dashArray: part.tabLeader === 'hyphen' ? [3, 2] : part.tabLeader === 'underscore' ? undefined : [.8, 2.2],
      });
    }
    return;
  }
  const spacing = part.style.letterSpacing ?? 0;
  const draw = (visible: string, x: number, atSize: number) => {
    if (spacing) context.smallCapsFonts.drawTrackedText(context.page, font, visible, x, y, atSize, color, spacing);
    else context.page.drawText(visible, { font, x, y, size: atSize, color });
  };
  if (!part.style.smallCaps) {
    draw(part.text, x, size);
    return;
  }
  for (const run of smallCapsParts(font, part.text)) {
    const atSize = size * run.scale;
    if (run.scale === 1) draw(run.visible, x, atSize);
    else context.smallCapsFonts.drawPart(context.page, await getFontForStyle(context, part.style, true,part.text), run, x, y, atSize, color, spacing);
    x += measureCapsPart(font, run, size, spacing);
  }
}

interface StyledWord {
  text: string;
  style: PdfTextStyle;
  isWhitespace: boolean;
  tabAdvance?: number;
  tabLeader?: WriterTabLeader;
  href?: string;
}

interface StyledLine {
  words: StyledWord[];
  width: number;
  height: number;
  softWrapped: boolean;
}

async function wrapStyledText(
  context: DrawContext,
  children: PdfInlineText[],
  maxWidth: number,
  defaultFontSize: number,
  firstWidth = maxWidth,
  tabInterval = 36,
  tabStops?: WriterTabStop[],
  blockInset = 0,
): Promise<StyledLine[]> {
  const groups: Array<{ parts: StyledWord[]; kind: 'space' | 'word' | 'break' | 'tab' }> = [];
  for (const child of children) {
    for (const text of child.text.replace(/\r\n?/g, '\n').match(/[ \n\t]|[^ \n\t]+/g) ?? []) {
      const kind = text === '\n' ? 'break' : text === '\t' ? 'tab' : text === ' ' ? 'space' : 'word';
      const part = { text, style: child.style, isWhitespace: kind === 'space', href: child.href };
      const last = groups.at(-1);
      // A style or highlight boundary inside a word is not a wrap opportunity.
      if (kind === 'word' && last?.kind === 'word') last.parts.push(part);
      else groups.push({ parts: [part], kind });
    }
  }

  const lines: StyledLine[] = [];
  let lineWords: StyledWord[] = [];
  let lineWidth = 0;
  let height = defaultFontSize * 1.25;
  const measure = async (part: StyledWord) => measureStyledRun(
    await getFontForStyle(context, part.style,false,part.text), part, part.style.fontSize ?? defaultFontSize,
  );
  const flush = async (softWrapped: boolean) => {
    if (softWrapped) {
      while (lineWords.at(-1)?.isWhitespace) lineWidth -= await measure(lineWords.pop()!);
    }
    lines.push({ words: lineWords, width: lineWidth, height, softWrapped });
    lineWords = [];
    lineWidth = 0;
    height = defaultFontSize * 1.25;
  };
  for (const [index, group] of groups.entries()) {
    if (group.kind === 'break') {
      await flush(false);
      continue;
    }
    if (group.kind === 'tab') {
      const firstIndent = lines.length === 0 ? maxWidth - firstWidth : 0;
      const limit = lines.length === 0 ? firstWidth : maxWidth;
      const at = lineWidth + firstIndent;
      let advance: number;
      let leader: WriterTabLeader = 'none';
      if (tabStops) {
        const field: StyledWord[] = [];
        for (let k = index + 1; k < groups.length && groups[k].kind !== 'tab' && groups[k].kind !== 'break'; k++) {
          field.push(...groups[k].parts);
        }
        let offset = writerDecimalAnchor(field.map(p => p.text).join(''));
        let width = 0;
        let decimal = 0;
        for (const part of field) {
          const full = await measure(part);
          width += full;
          if (offset >= part.text.length) decimal += full;
          else if (offset > 0) decimal += await measure({ ...part, text: part.text.slice(0, offset) });
          offset -= part.text.length;
        }
        ({ advance, leader } = resolveWriterTab(tabStops, at + blockInset, blockInset + maxWidth, { width, decimal }));
      } else {
        advance = (Math.floor(at / tabInterval) + 1) * tabInterval - at;
      }
      if (lineWidth + advance <= limit + .025) {
        lineWords.push({ ...group.parts[0], tabAdvance: advance, tabLeader: leader });
        lineWidth += advance;
      } else if (lineWords.length) await flush(true);
      continue;
    }
    let width = 0;
    for (const part of group.parts) width += await measure(part);
    const limit = () => lines.length === 0 ? firstWidth : maxWidth;
    if (lineWords.length && lineWidth + width > limit()) {
      await flush(true);
      if (group.kind === 'space') continue;
    }
    if (width > limit()) throw new Error('Writer text run is wider than its box. Resize the box before PDF export.');
    lineWords.push(...group.parts);
    lineWidth += width;
    for (const part of group.parts) height = Math.max(height, (part.style.fontSize ?? defaultFontSize) * 1.25);
  }
  if (lineWords.length || groups.at(-1)?.kind === 'break' || !lines.length) await flush(false);

  return lines;
}

type FlowBlockSlice = {
  lines: StyledLine[];
  start: number;
  end: number;
  suppressListTail?: boolean;
};

type FlowTextBlock = Extract<PdfBlock, {type: 'paragraph' | 'heading'}>;

async function prepareFlowTextBlock(context: DrawContext, block: FlowTextBlock, maxWidth: number, defaultFontSize: number, plannedLines?: StyledLine[]) {
  const isHeading = block.type === 'heading';
  const headingSize = isHeading ? WRITER_HEADING_SIZE[block.tag] : defaultFontSize;
  const typography = block.typography;
  const defaults = isHeading ? WRITER_HEADING_SPACING[block.tag] : WRITER_PARAGRAPH_SPACING;
  const indentWidth = (block.type === 'paragraph' ? (block.indent ?? 0) * 12 : 0) + (typography?.left ?? 0);
  const firstIndent = typography?.firstLine ?? 0;
  const lineWidth = Math.max(1, maxWidth - indentWidth - (typography?.right ?? 0));
  const children = !isHeading ? block.children : block.children.map(child => ({
    ...child, style: {
      ...child.style, bold: child.style.explicitWeight ? child.style.bold : true,
      fontSize: child.style.fontSize ?? headingSize,
    },
  }));
  const lines = plannedLines ?? await wrapStyledText(
    context, children, lineWidth, headingSize, Math.max(1, lineWidth - firstIndent),
    typography?.tabInterval, typography?.tabStops, indentWidth,
  );
  return { headingSize, typography, defaults, indentWidth, firstIndent, lineWidth, lines };
}

function textFlowAdvance(layout: Awaited<ReturnType<typeof prepareFlowTextBlock>>, line: StyledLine) {
  return layout.typography?.linePoints ?? line.height / 1.25 * (layout.typography?.line ?? layout.defaults.line);
}

/** Budget the visible excursions of glyphs and rich-text decoration, not
 * only the baseline advance. Kept identical between allocator and paint.
 * Ordinary (non-flow) rendering keeps its current typography unchanged. */
function flowLineMetrics(line: StyledLine, step: number, defaultSize: number, list = false) {
  const fontHeight = line.height / 1.25;
  const base = list ? fontHeight : (step - fontHeight) / 2 + fontHeight * .84;
  let rise = fontHeight * .9;
  let descent = fontHeight * .29;
  for (const word of line.words) {
    const size = word.style.fontSize ?? defaultSize;
    if (word.style.backgroundColor && word.style.backgroundColor !== 'transparent') {
      rise = Math.max(rise, size * 1.25 - line.height * .15);
      descent = Math.max(descent, line.height * .15);
    }
    if (word.style.underline) descent = Math.max(descent, 1 + size * .035);
  }
  const baselineFromTop = Math.max(base, rise);
  const offset = baselineFromTop - base;
  const advance = Math.max(step + offset, baselineFromTop + descent);
  return { baselineFromTop, advance, extent: advance };
}

function writerListPrefix(block: Extract<PdfBlock, { type: 'list' }>, index: number) {
  if (block.listType === 'number') return `${(block.start ?? 1) + index}. `;
  if (block.listType === 'check') return block.items[index].checked ? '[x] ' : '[ ] ';
  return '• ';
}

export interface BlankWriterFlowFragment {
  pageIndex: number;
  rect: PdfRect;
  parts: Array<{ block: PdfBlock; slice: FlowBlockSlice; sourceBlockIndex?:number }>;
  table?: { start: number; end: number; data: MeasuredFlowTable; fitted?: boolean };
}

export interface BlankWriterFlowPlan {
  story: WriterElementV2;
  pageCount: number;
  fragments: BlankWriterFlowFragment[];
}

function createFlowDrawContext(doc: PDFDocumentT, page: PDFPageT, story: WriterElementV2, lib: PdfLibNs): DrawContext {
  return {
    doc, page, fontCache: new Map(), smallCapsFonts: new PdfSmallCapsFonts(lib),
    elementFontFamily: story.style.fontFamily, elementTextColor: story.style.textColor,
    assetsById: new Map(), embeddedAssetIds: new Set(), pendingLinks: [], elementEmbeddedAssetIds: new Set(),
  };
}

const MAX_FLOW_SOURCE_CHARS = 120_000;
const MAX_FLOW_BLOCKS = 2500;

export async function planBlankWriterFlow(meta: WriterDocumentMetaV2, elements: readonly WriterElementV2[]): Promise<BlankWriterFlowPlan | null> {
  const stories = elements.filter(element => element.flowToPages === true && !element.hidden);
  if (!stories.length) return null;
  if (meta.mode !== 'blankDocument') throw new Error('Auto-flow is only available in blank Writer documents. Existing PDF pages are unchanged.');
  if (stories.length !== 1) throw new Error('Use Auto-flow on one Writer box, note, or table per document.');
  const story = stories[0];
  if (!['richTextBox', 'richNote', 'tableBox'].includes(story.type) || story.pageIndex !== meta.pageCount - 1) {
    throw new Error('Move the Auto-flow box, note, or table to the last manual page before exporting.');
  }
  const setup = meta.pageSetup;
  const rect = story.rect;
  const padding = story.type === 'tableBox' ? 0 : story.style.padding ?? 8;
  const fontSize = story.style.fontSize ?? DEFAULT_FONT_SIZE;
  const continuation = {
    x: setup.marginLeft, y: setup.marginBottom, width: rect.width,
    height: setup.height - Math.max(setup.marginTop, normalizeWriterRunningHeader(setup.runningHeader) ? WRITER_HEADER_RULE_Y + 8 : 0) - setup.marginBottom,
  };
  if (![rect.x, rect.y, rect.width, rect.height, continuation.height, padding, fontSize].every(Number.isFinite)
    || rect.x < 0 || rect.y < 0 || rect.x + rect.width > setup.width + .025 || rect.y + rect.height > setup.height + .025
    || rect.width <= 2 * padding || rect.height <= 2 * padding || continuation.height <= 2 * padding) {
    throw new Error('The Auto-flow box is outside the printable page. Adjust its position or page setup.');
  }
  if (story.type === 'tableBox') {
    const width = Math.min(rect.width, setup.width - setup.marginLeft - setup.marginRight);
    if (!(width > 0)) throw new Error('Continuation page has no printable width.');
    const firstData = await measureFlowTable(story, rect.width);
    const continuationData = width === rect.width ? firstData : await measureFlowTable(story, width);
    const fragments: BlankWriterFlowFragment[] = [];
    let cursor = 0;
    for (let i=0; cursor < firstData.groups.length; i++) {
      const slot = i ? {...continuation,width} : rect;
      const data = i ? continuationData : firstData;
      const firstHeight = Math.max(0, rect.y + rect.height - Math.max(rect.y, setup.marginBottom));
      const frame = allocateRecoveringTableRegion(data.groups,data.heights,data.headerHeight,i?slot.height:firstHeight,cursor,i>0);
      fragments.push({pageIndex:story.pageIndex+i,rect:{...slot,height:frame.height||slot.height,
        y:frame.height?slot.y+slot.height-frame.height:slot.y},parts:[],
        table:frame.end>frame.start?{start:frame.start,end:frame.end,data:fitMeasuredFlowFrame(data,frame.scale),fitted:frame.scale<1}:undefined});
      cursor=frame.next;
    }
    return {story,fragments,pageCount:meta.pageCount+fragments.length-1};
  }
  const data = await measureFlowStory(story, rect.width, padding, fontSize);
  const frames = allocateWriterFlowFrames(data.map(unit => unit.measure), rect.height - 2 * padding, continuation.height - 2 * padding);
  if (frames.length > 1 && continuation.x + continuation.width > setup.width - setup.marginRight + .025) {
    throw new Error('The Auto-flow box is wider than the continuation page margins. Narrow the box or adjust the margins.');
  }
  const fragments = frames.map((frame, i) => flowFragment(frame, data, story.pageIndex + i, i ? continuation : rect));
  return { story, fragments, pageCount: meta.pageCount + frames.length - 1 };
}

async function measureFlowStory(story: WriterElementV2, width: number, padding: number, fontSize: number, archivalFontMode?: boolean) {
  if ((story.plainText?.length ?? 0) > MAX_FLOW_SOURCE_CHARS || (story.editorStateJson?.length ?? 0) > MAX_FLOW_SOURCE_CHARS * 8) {
    throw new Error('This Auto-flow story is too large. Divide it into shorter documents.');
  }
  const sourceBlocks = editorStateToPdfBlocks(story.editorStateJson, story.plainText ?? '', { strict: true });
  if (sourceBlocks.some(block => block.type === 'image' || block.type === 'table') || story.assetIds?.length || story.imageAssetId) {
    throw new Error('Auto-flow supports text, headings, and lists. Use a separate box for a table or image.');
  }
  const lib = await ensurePdfLibLoaded();
  const scratch = await lib.PDFDocument.create();
  if (archivalFontMode) scratch.registerFontkit(await loadArchivalFontkit());
  const context = createFlowDrawContext(scratch, scratch.addPage(), story, lib);
  context.archivalFontMode = archivalFontMode;
  const data: Array<{ block: PdfBlock; measure: FlowMeasuredBlock; lines: StyledLine[]; suppressListTail?: boolean; sourceBlockIndex:number }> = [];
  for (const [sourceBlockIndex,block] of sourceBlocks.entries()) {
    if (block.type === 'paragraph' || block.type === 'heading') {
      const layout = await prepareFlowTextBlock(context, block, width - 2 * padding, fontSize);
      if (layout.indentWidth + layout.firstIndent < -padding) {
        throw new Error('A hanging indent extends outside the Auto-flow box. Adjust the indent before exporting.');
      }
      data.push({ block, sourceBlockIndex, lines: layout.lines, measure: {
        kind: block.type, before: layout.typography?.before ?? 0,
        after: layout.typography?.after ?? layout.defaults.after,
        lines: layout.lines.map(line => flowLineMetrics(line, textFlowAdvance(layout, line), layout.headingSize)),
      } });
    } else if (block.type === 'list') {
      for (const [index, item] of block.items.entries()) {
        const prefixFont = await getFontForStyle(context, { bold: true });
        const indent = Math.max((item.indent ?? 1) * 15, measureText(prefixFont, writerListPrefix(block, index), fontSize) + 4);
        const itemWidth = width - 2 * padding - indent;
        if (itemWidth <= 0) throw new Error('The list marker is wider than the Auto-flow box. Use a wider box.');
        const lines = await wrapStyledText(context, item.children, itemWidth, fontSize);
        const suppressListTail = index !== block.items.length - 1;
        data.push({ sourceBlockIndex, block: { ...block, start: (block.start ?? 1) + index, items: [item] },
          lines, suppressListTail, measure: {
            kind: 'list-item', before: 0, after: suppressListTail ? 2 : 6,
            lines: lines.map(line => flowLineMetrics(line, line.height + 2, fontSize, true)),
          },
        });
        if (data.length > MAX_FLOW_BLOCKS) throw new Error('This Auto-flow story has too many blocks. Divide it into shorter documents.');
      }
    }
    if (data.length > MAX_FLOW_BLOCKS) throw new Error('This Auto-flow story has too many blocks. Divide it into shorter documents.');
  }
  return data;
}

function flowFragment(frame: FlowFrame, data: Awaited<ReturnType<typeof measureFlowStory>>, pageIndex: number, rect: PdfRect): BlankWriterFlowFragment {
  return { pageIndex, rect, parts: frame.ranges.map(range => {
    const unit = data[range.blockIndex];
    return { block: unit.block, sourceBlockIndex:unit.sourceBlockIndex, slice: {
      lines: unit.lines, start: range.startLine, end: range.endLine, suppressListTail: unit.suppressListTail,
    } };
  }) };
}

export interface ExistingPdfWriterFlowPlan {
  story: WriterElementV2;
  remainingLines: number;
  unplacedRows?: { first: number; last: number } | null;
  fragments: Array<BlankWriterFlowFragment & { approved: PdfRect; basis: PdfFlowPageBasis; appended?: boolean }>;
  warnings?: string[];
  continuationPageCount?: number;
}

export function pdfFlowOverflowMessage(remainingLines: number): string {
  return `${remainingLines} laid-out ${remainingLines === 1 ? 'line does' : 'lines do'} not fit. Draw another continuation box, or use Organize → Insert Blank Page and approve a box on that page. No pages were added.`;
}

export function pdfFlowTableRowsLabel({ first, last }: { first: number; last: number }) {
  return first === last ? `Row ${first}` : `Rows ${first}–${last}`;
}

export function pdfFlowTableOverflowMessage(rows: { first: number; last: number }) {
  return `${pdfFlowTableRowsLabel(rows)} ${rows.first === rows.last ? 'does' : 'do'} not fit in the approved boxes. Draw a larger box or approve another on a later page. No pages were added.`;
}

/** One source document can contain multiple independently owned stories.
 * Measure against the original page tree; allocate appended pages in the
 * same stable z-order used by rendering, without mutating the source. */
export async function planExistingPdfWriterFlows(doc:PDFDocumentT,elements:readonly WriterElementV2[],archivalFontMode?:boolean):Promise<ExistingPdfWriterFlowPlan[]>{
  const stories=elements.filter(element=>element.pdfFlowSlots!==undefined&&!element.hidden).sort((a,b)=>a.style.zIndex-b.style.zIndex);
  const plans:ExistingPdfWriterFlowPlan[]=[];
  let offset=0;
  for(const story of stories){
    const plan=await planExistingPdfWriterFlow(doc,elements,archivalFontMode,story.id);
    if(!plan)continue;
    plans.push({...plan,fragments:plan.fragments.map(frame=>frame.appended?{...frame,pageIndex:frame.pageIndex+offset}:frame)});
    offset+=plan.continuationPageCount??0;
  }
  return plans;
}

export async function planExistingPdfWriterFlow(doc: PDFDocumentT, elements: readonly WriterElementV2[], archivalFontMode?: boolean, storyId?:string): Promise<ExistingPdfWriterFlowPlan | null> {
  const stories = elements.filter(element => element.pdfFlowSlots !== undefined && !element.hidden);
  if (!stories.length) return null;
  const story=storyId===undefined?(stories.length===1?stories[0]:undefined):stories.find(element=>element.id===storyId);
  if(!story)throw new Error('Select the source Writer story for this layout.');
  const isTable = story.type === 'tableBox';
  const padding = isTable ? 0 : story.style.padding ?? 8;
  const fontSize = story.style.fontSize ?? DEFAULT_FONT_SIZE;
  if (!['richTextBox', 'richNote', 'tableBox'].includes(story.type) || !Number.isFinite(padding) || padding < 0 || !Number.isFinite(fontSize) || fontSize <= 0) {
    throw new Error('Auto-flow needs a valid Writer box, note, or table.');
  }
  const slots = story.pdfFlowSlots!;
  if (!Array.isArray(slots) || slots.length > 63) throw new Error('Use at most 63 approved continuation boxes.');
  const pages = doc.getPages();
  const targets = [{ pageIndex: story.pageIndex, rect: story.rect, basis: story.pdfFlowBasis }, ...slots];
  const validated: Array<{ pageIndex: number; rect: PdfRect; basis: PdfFlowPageBasis }> = [];
  const warnings: string[] = [];
  const skipTableRegion = (message: string) => { if (!isTable) throw new Error(message); warnings.push(message + ' Table content will continue in available space or on new pages.'); };
  let previousPage = -1;
  for (const target of targets) {
    if (!target || !Number.isInteger(target.pageIndex) || target.pageIndex < 0 || target.pageIndex >= pages.length) {
      skipTableRegion('A continuation page is unavailable.'); continue;
    }
    if (target.pageIndex <= previousPage) { skipTableRegion('Continuation boxes are no longer in page order.'); continue; }
    previousPage = target.pageIndex;
    const basis = await readPdfFlowPageBasis(pages[target.pageIndex]);
    if (!target.basis || !sameFlowBasis(basis, target.basis)) {
      skipTableRegion(`Page ${target.pageIndex + 1} geometry changed.`); continue;
    }
    const rect = target.rect;
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
      || rect.x < 0 || rect.y < 0 || rect.x + rect.width > basis.width + .025 || rect.y + rect.height > basis.height + .025
      || rect.width <= 2 * padding || rect.height <= 2 * padding) {
      skipTableRegion(`The Auto-flow box on page ${target.pageIndex + 1} is outside the page or too small.`); continue;
    }
    if (elements.some(element => element.id !== story.id && !element.hidden &&
      ((element.pageIndex===target.pageIndex&&intersectsFlowRect(element.rect,rect))
        ||element.pdfFlowSlots?.some(slot=>slot.pageIndex===target.pageIndex&&intersectsFlowRect(slot.rect,rect))))) {
      skipTableRegion(`The Auto-flow box on page ${target.pageIndex + 1} overlaps another Writer element.`); continue;
    }
    validated.push({ ...target, basis });
  }
  if (isTable) {
    const cache = new Map<number, Promise<MeasuredFlowTable>>();
    const measured = (width:number) => {
      let result=cache.get(width);
      if(!result){result=measureFlowTable(story,width,archivalFontMode);cache.set(width,result);}
      return result;
    };
    const fragments: ExistingPdfWriterFlowPlan['fragments'] = [];
    let cursor=0;
    let continuationPageCount=0;
    const appendBasis = await readPdfFlowPageBasis(pages[story.pageIndex] ?? pages[0]);
    // A fresh page uses the source's displayed physical dimensions and no
    // rotation/UserUnit. Existing source content and page indices stay intact.
    const basis: PdfFlowPageBasis={x:0,y:0,width:appendBasis.width,height:appendBasis.height,rotation:0,userUnit:1};
    const mx=Math.min(36,basis.width*.08), my=Math.min(36,basis.height*.08);
    const freshRect={x:mx,y:my,width:Math.min(story.rect.width,basis.width-2*mx),height:basis.height-2*my};
    if (!(freshRect.width>0 && freshRect.height>0)) throw new Error('No printable continuation page area.');
    for (let i=0;;i++) {
      const existing=validated[i];
      const appended=!existing;
      const target=existing ?? {pageIndex:pages.length+continuationPageCount,rect:freshRect,basis};
      const data=await measured(target.rect.width);
      if(data.recoveredTopology && !warnings.includes('Inconsistent merged cells were recovered for output; the editable source is unchanged.'))
        warnings.push('Inconsistent merged cells were recovered for output; the editable source is unchanged.');
      if(cursor>=data.groups.length)break;
      const frame=allocateRecoveringTableRegion(data.groups,data.heights,data.headerHeight,target.rect.height,cursor,appended);
      if(appended)continuationPageCount++;
      if(frame.scale<1)warnings.push(`Rows ${frame.start+1}–${frame.end} fitted on a continuation page. Original cell text and font settings retained.`);
      fragments.push({pageIndex:target.pageIndex,basis:target.basis,approved:target.rect,appended,
        rect:{...target.rect,y:target.rect.y+target.rect.height-frame.height,height:frame.height},
        parts:[],table:frame.height?{start:frame.start,end:frame.end,data:fitMeasuredFlowFrame(data,frame.scale),fitted:frame.scale<1}:undefined});
      cursor=frame.next;
    }
    return {story,remainingLines:0,unplacedRows:null,fragments,warnings,continuationPageCount};
  }
  // Text and notes retain their existing finite-region policy.
  const width = Math.min(...validated.map(target => target.rect.width));
  const data = await measureFlowStory(story, width, padding, fontSize, archivalFontMode);
  const { frames, remainingLines } = allocateApprovedWriterFlowFrames(data.map(unit => unit.measure), validated.map(target => target.rect.height - 2 * padding));
  const fragments = frames.map((frame, index) => {
    const { pageIndex, rect, basis } = validated[index];
    const layoutRect = { ...rect, width };
    return { ...flowFragment(frame, data, pageIndex, layoutRect), basis, approved: rect };
  });
  return { story, remainingLines, fragments };
}

function intersectsFlowRect(a: PdfRect, b: PdfRect) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Both output paths append exactly this clipped vector paint to the original.
 * Preview uses transparent, display-space pages instead of copying the PDF. */
export async function drawExistingPdfWriterFlow(doc: PDFDocumentT, plan: ExistingPdfWriterFlowPlan, preview: boolean, archivalFontMode?: boolean,fontWarnings?:Set<string>) {
  const lib = await ensurePdfLibLoaded();
  if (archivalFontMode) doc.registerFontkit(await loadArchivalFontkit());
  const { story } = plan;
  const padding = story.style.padding ?? 8;
  const fontSize = story.style.fontSize ?? DEFAULT_FONT_SIZE;
  if (!preview) {
    for (const frame of plan.fragments) {
      if (!frame.appended) continue;
      if(frame.pageIndex!==doc.getPageCount())throw new Error('Continuation page order changed.');
      doc.addPage([frame.basis.width,frame.basis.height]);
    }
  }
  const pages = doc.getPages();
  const main = createFlowDrawContext(doc, preview ? pages[0] : pages[story.pageIndex], story, lib);
  main.archivalFontMode = archivalFontMode;
  main.fontWarnings=fontWarnings;
  for (const [index, frame] of plan.fragments.entries()) {
    if (!frame.parts.length && !frame.table) continue;
    const page = preview ? pages[index] : pages[frame.pageIndex];
    const matrix = flowDisplayMatrix(frame.basis);
    const context = { ...main, page, flow: new Map(frame.parts.map(part => [part.block, part.slice])) };
    const { x, y, width, height } = frame.approved;
    page.pushOperators(lib.pushGraphicsState(), ...(preview ? [] : [lib.concatTransformationMatrix(...matrix)]),
      lib.rectangle(x, y, width, height), lib.clip(), lib.endPath());
    const start = context.pendingLinks.length;
    if (frame.table) {
      await drawFlowTableFrame(context, story, frame.rect, frame.table);
    } else {
      drawBoxBackground(page, story, frame.rect);
      await drawRichBlocks(context, frame.parts.map(part => part.block), frame.rect, padding, fontSize, frame.rect.y + frame.rect.height - padding);
    }
    page.pushOperators(lib.popGraphicsState());
    if (preview) continue;
    for (const link of context.pendingLinks.splice(start)) {
      const lx = Math.max(x, link.x), ly = Math.max(y, link.y);
      const lw = Math.min(x + width, link.x + link.width) - lx, lh = Math.min(y + height, link.y + link.height) - ly;
      if (lw > 0 && lh > 0) registerLinkAnnotation(doc, { ...link, ...transformFlowRect({ x: lx, y: ly, width: lw, height: lh }, matrix) }, archivalFontMode);
    }
  }
  await main.smallCapsFonts.finalize(doc);
}

export async function drawBlankWriterFlowIntoDocument(doc: PDFDocumentT, plan: BlankWriterFlowPlan): Promise<void> {
  const lib = await ensurePdfLibLoaded();
  const { story } = plan;
  const pages = doc.getPages();
  if (pages.length !== plan.pageCount) throw new Error('Auto-flow PDF page count does not match its layout.');
  const main = createFlowDrawContext(doc, pages[story.pageIndex], story, lib);
  const padding = story.style.padding ?? 8;
  for (const frame of plan.fragments) {
    if (frame.table) {
      const page = pages[frame.pageIndex];
      page.pushOperators(lib.pushGraphicsState(), lib.rectangle(frame.rect.x, frame.rect.y, frame.rect.width, frame.rect.height), lib.clip(), lib.endPath());
      await drawFlowTableFrame({ ...main, page }, plan.story, frame.rect, frame.table);
      page.pushOperators(lib.popGraphicsState());
      continue;
    }
    if (!frame.parts.length) continue;
    const page = pages[frame.pageIndex];
    const context = { ...main, page, flow: new Map(frame.parts.map(part => [part.block, part.slice])) };
    drawBoxBackground(page, story, frame.rect);
    await drawRichBlocks(context, frame.parts.map(part => part.block), frame.rect, padding,
      story.style.fontSize ?? DEFAULT_FONT_SIZE, frame.rect.y + frame.rect.height - padding);
  }
  await main.smallCapsFonts.finalize(doc);
  for (const link of main.pendingLinks) registerLinkAnnotation(doc, link);
}

async function drawRichBlocks(
  context: DrawContext,
  blocks: PdfBlock[],
  rect: PdfRect,
  padding: number,
  defaultFontSize: number,
  startY: number,
): Promise<number> {
  let y = startY;
  const maxWidth = Math.max(1, rect.width - padding * 2);
  let pendingAfter = 0;

  for (const block of blocks) {
    // Adjacent text blocks in the Writer preview collapse their vertical margins.
    // Do not charge both the previous bottom margin and the next top margin.
    if (block.type !== 'paragraph' && block.type !== 'heading') {
      y -= pendingAfter;
      pendingAfter = 0;
    }
    if (y < rect.y + padding) throw new Error('Writer rich content does not fit in its box. Resize the box before PDF export.');

    if (block.type === 'paragraph' || block.type === 'heading') {
      const slice = context.flow?.get(block);
      const layout = await prepareFlowTextBlock(context, block, maxWidth, defaultFontSize, slice?.lines);
      const { headingSize, typography, defaults, indentWidth, firstIndent, lineWidth, lines } = layout;
      const start = slice?.start ?? 0;
      const end = slice?.end ?? lines.length;
      y -= start === 0 ? Math.max(pendingAfter, typography?.before ?? 0) : 0;

      for (let index = start; index < end; index += 1) {
        const line = lines[index];
        const fontHeight = line.height / 1.25;
        const nominal = textFlowAdvance(layout, line);
        const measured = slice ? flowLineMetrics(line, nominal, headingSize) : null;
        const step = measured?.advance ?? nominal;
        const baselineY = y - (measured?.baselineFromTop ?? ((step - fontHeight) / 2 + fontHeight * .84));
        if (y - Math.max(fontHeight, step) < rect.y + padding - 0.025) {
          throw new Error('Writer rich content does not fit in its box. Resize the box before PDF export.');
        }

        const inset = index === 0 ? firstIndent : 0;
        const availableWidth = lineWidth - inset;
        let startX = rect.x + padding + indentWidth + inset;
        const positionalTabs = typography?.tabStops && line.words.some(word => word.tabAdvance !== undefined);
        if (!positionalTabs && block.alignment === 'right') {
          startX += availableWidth - line.width;
        } else if (!positionalTabs && block.alignment === 'center') {
          startX += (availableWidth - line.width) / 2;
        }

        const spaces = block.alignment === 'justify' && line.softWrapped && !line.words.some(word => word.tabAdvance !== undefined)
          ? line.words.filter(word => word.isWhitespace).length : 0;
        const extraGap = spaces ? Math.max(0, availableWidth - line.width) / spaces : 0;
        if (!context.measuring) {
          for (const stop of typography?.tabStops ?? []) {
            if (stop.alignment !== 'bar' || stop.position < indentWidth || stop.position > indentWidth + lineWidth) continue;
            const x = rect.x + padding + stop.position;
            context.page.drawLine({
              start: { x, y }, end: { x, y: y - step }, thickness: .6,
              color: rgb(.07, .09, .15),
            });
          }
        }
        let currentX = startX;
        for (const word of line.words) {
          const font = await getFontForStyle(context, word.style,false,word.text);
          const size = word.style.fontSize ?? headingSize;
          const wordWidth = measureStyledRun(font, word, size) + (word.isWhitespace ? extraGap : 0);

          if (word.style.backgroundColor && word.style.backgroundColor !== 'transparent') {
            const bg = parseCssColor(word.style.backgroundColor, { r: 1, g: 1, b: 0 });
            context.page.drawRectangle({
              x: currentX,
              y: baselineY - line.height * 0.15,
              width: wordWidth,
              height: size * 1.25,
              color: rgb(bg.r, bg.g, bg.b),
            });
          }

          const textColor = parseCssColor(word.style.color ?? context.elementTextColor, { r: 0.07, g: 0.09, b: 0.15 });

          await drawStyledRun(context, font, word, currentX, baselineY, size, rgb(textColor.r, textColor.g, textColor.b));

          if (word.style.underline) {
            context.page.drawLine({
              start: { x: currentX, y: baselineY - 1 },
              end: { x: currentX + wordWidth, y: baselineY - 1 },
              thickness: size * 0.07,
              color: rgb(textColor.r, textColor.g, textColor.b),
            });
          }

          if (word.style.strikethrough) {
            context.page.drawLine({
              start: { x: currentX, y: baselineY + size * 0.35 },
              end: { x: currentX + wordWidth, y: baselineY + size * 0.35 },
              thickness: size * 0.07,
              color: rgb(textColor.r, textColor.g, textColor.b),
            });
          }

          if (word.href && !context.measuring && wordWidth > 0) {
            context.pendingLinks.push({
              page: context.page,
              x: currentX,
              y: baselineY - size * 0.2,
              width: wordWidth,
              height: size * 1.3,
              url: word.href,
            });
          }

          currentX += wordWidth;
        }

        y -= step;
      }

      pendingAfter = end === lines.length ? typography?.after ?? defaults.after : 0;
    } else if (block.type === 'list') {
      const slice = context.flow?.get(block);
      for (const [index, item] of block.items.entries()) {
        if (y < rect.y + padding) throw new Error('Writer rich content does not fit in its box. Resize the box before PDF export.');

        const indentLevel = item.indent ?? 1;
        const prefix = writerListPrefix(block, index);
        const prefixFont = await getFontForStyle(context, { bold: true });
        const prefixWidth = measureText(prefixFont, prefix, defaultFontSize);
        const listIndent = slice ? Math.max(indentLevel * 15, prefixWidth + 4) : indentLevel * 15;
        const itemMaxWidth = Math.max(1, maxWidth - listIndent);
        const lines = slice?.lines ?? await wrapStyledText(context, item.children, itemMaxWidth, defaultFontSize);
        const visibleLines = slice ? lines.slice(slice.start, slice.end) : lines;
        if (!visibleLines.length) continue;
        const prefixX = rect.x + padding + listIndent - prefixWidth - 4;

        if (y - visibleLines[0].height < rect.y + padding - 0.025) {
          throw new Error('Writer rich content does not fit in its box. Resize the box before PDF export.');
        }

        if (!slice?.start) context.page.drawText(prefix, {
          x: prefixX,
          y: y - (slice ? flowLineMetrics(lines[0], lines[0].height + 2, defaultFontSize, true).baselineFromTop : lines[0].height / 1.25),
          size: defaultFontSize,
          font: prefixFont,
          color: rgb(0.07, 0.09, 0.15),
        });

        for (const line of visibleLines) {
          const metrics = slice ? flowLineMetrics(line, line.height + 2, defaultFontSize, true) : null;
          const baselineY = y - (metrics?.baselineFromTop ?? line.height / 1.25);
          if (y - (metrics?.extent ?? line.height) < rect.y + padding - 0.025) {
            throw new Error('Writer rich content does not fit in its box. Resize the box before PDF export.');
          }

          let currentX = rect.x + padding + listIndent;
          for (const word of line.words) {
            const font = await getFontForStyle(context, word.style,false,word.text);
            const size = word.style.fontSize ?? defaultFontSize;
            const wordWidth = measureStyledRun(font, word, size);

            if (word.style.backgroundColor && word.style.backgroundColor !== 'transparent') {
              const bg = parseCssColor(word.style.backgroundColor, { r: 1, g: 1, b: 0 });
              context.page.drawRectangle({
                x: currentX,
                y: baselineY - line.height * 0.15,
                width: wordWidth,
                height: size * 1.25,
                color: rgb(bg.r, bg.g, bg.b),
              });
            }

            const textColor = parseCssColor(word.style.color ?? context.elementTextColor, { r: 0.07, g: 0.09, b: 0.15 });

            await drawStyledRun(context, font, word, currentX, baselineY, size, rgb(textColor.r, textColor.g, textColor.b));

            if (word.style.underline) {
              context.page.drawLine({
                start: { x: currentX, y: baselineY - 1 },
                end: { x: currentX + wordWidth, y: baselineY - 1 },
                thickness: size * 0.07,
                color: rgb(textColor.r, textColor.g, textColor.b),
              });
            }

            if (word.style.strikethrough) {
              context.page.drawLine({
                start: { x: currentX, y: baselineY + size * 0.35 },
                end: { x: currentX + wordWidth, y: baselineY + size * 0.35 },
                thickness: size * 0.07,
                color: rgb(textColor.r, textColor.g, textColor.b),
              });
            }

            if (word.href && !context.measuring && wordWidth > 0) {
              context.pendingLinks.push({
                page: context.page,
                x: currentX,
                y: baselineY - size * 0.2,
                width: wordWidth,
                height: size * 1.3,
                url: word.href,
              });
            }

            currentX += wordWidth;
          }

          y -= metrics?.advance ?? line.height + 2;
        }

        if (!slice) y -= 2;
      }
      if (!slice) y -= 4;
      else if (slice.end === slice.lines.length) pendingAfter = slice.suppressListTail ? 2 : 6;
    } else if (block.type === 'image') {
      const asset = Array.from(context.assetsById.values()).find((a) => a.dataUrl === block.src) ||
                    context.assetsById.get(block.src);

      const src = asset ? asset.dataUrl : block.src;
      if (!/^data:image\/(?:png|jpe?g);base64,/i.test(src)) throw new Error('Writer inline image is missing or has an unsupported format.');
      {
          const imageBytes = dataUrlToBytes(src);
          const isPng = /^data:image\/png;/i.test(src);
          const image = isPng
            ? await context.doc.embedPng(imageBytes)
            : await context.doc.embedJpg(imageBytes);

          let imgWidth = block.width === 'inherit' ? image.width : block.width;
          let imgHeight = block.height === 'inherit' ? image.height : block.height;
          if (block.width === 'inherit' && block.height !== 'inherit') imgWidth = image.width * imgHeight / image.height;
          if (block.height === 'inherit' && block.width !== 'inherit') imgHeight = image.height * imgWidth / image.width;
          if (![imgWidth, imgHeight].every(v => Number.isFinite(v) && v > 0)) throw new Error('Writer inline image dimensions are invalid.');

          const maxImgWidth = maxWidth;
          const captionHeight = block.caption ? 15 : 0;
          const maxImgHeight = y - rect.y - padding - captionHeight - 4;
          if (maxImgHeight <= 0) throw new Error('Writer inline image does not fit in its box.');
          const scale = Math.min(maxImgWidth / imgWidth, maxImgHeight / imgHeight, 1);

          imgWidth = imgWidth * scale;
          imgHeight = imgHeight * scale;

          if (y - imgHeight < rect.y + padding) {
            throw new Error('Writer rich content does not fit in its box. Resize the box before PDF export.');
          }

          context.page.drawImage(image, {
            x: rect.x + padding + (maxWidth - imgWidth) / 2,
            y: y - imgHeight,
            width: imgWidth,
            height: imgHeight,
          });

          if (asset && !context.measuring) {
            context.embeddedAssetIds.add(asset.id);
            context.elementEmbeddedAssetIds.add(asset.id);
          }

          y -= imgHeight + 4;

          if (block.caption) {
            const captionFont = await getFontForStyle(context, { italic: true },false,block.caption);
            const captionSize = 9;
            const captionWidth = measureText(captionFont, block.caption, captionSize);
            if (captionWidth > maxWidth) throw new Error('Writer image caption does not fit in its box.');
            const captionX = rect.x + padding + (maxWidth - captionWidth) / 2;

            context.page.drawText(block.caption, {
              x: captionX,
              y: y - captionSize,
              size: captionSize,
              font: captionFont,
              color: rgb(0.39, 0.45, 0.55),
            });
            y -= captionSize + 6;
          }
      }
    } else if (block.type === 'table') {
      if (block.rows.length === 0) continue;
      const numCols = Math.max(...block.rows.map((row) => row.cells.length));
      if (numCols === 0) continue;

      const colWidth = maxWidth / numCols;
      const cellPadding = 4;
      const minCellRowHeight = 18;

      for (const row of block.rows) {
        if (y < rect.y + padding) throw new Error('Writer rich content does not fit in its box. Resize the box before PDF export.');

        let rowHeight = minCellRowHeight;


        for (const cell of row.cells) {
          const measureRect: PdfRect = {
            x: 0,
            y: 0,
            width: colWidth,
            height: 9999,
          };
          const finalY = await drawRichBlocks(
            { ...context, measuring: true, pendingLinks: [], embeddedAssetIds: new Set(), elementEmbeddedAssetIds: new Set(), page: { ...context.page, drawText() {}, drawRectangle() {}, drawLine() {}, drawImage() {} } as unknown as PDFPageT },
            cell.children,
            measureRect,
            cellPadding,
            Math.max(1, defaultFontSize - 1),
            9999 - cellPadding,
          );
          const cellConsumedHeight = 9999 - finalY + cellPadding;
          rowHeight = Math.max(rowHeight, cellConsumedHeight);
        }

        if (y - rowHeight < rect.y + padding) {
          throw new Error('Writer rich content does not fit in its box. Resize the box before PDF export.');
        }

        for (let colIdx = 0; colIdx < row.cells.length; colIdx++) {
          const cell = row.cells[colIdx];
          const cellX = rect.x + padding + colIdx * colWidth;
          const cellY = y - rowHeight;

          context.page.drawRectangle({
            x: cellX,
            y: cellY,
            width: colWidth,
            height: rowHeight,
            borderColor: rgb(0.8, 0.82, 0.86),
            borderWidth: 1,
            color: rgb(1, 1, 1),
          });

          const cellRect: PdfRect = {
            x: cellX,
            y: cellY,
            width: colWidth,
            height: rowHeight,
          };
          await drawRichBlocks(
            context,
            cell.children,
            cellRect,
            cellPadding,
            Math.max(1, defaultFontSize - 1),
            cellY + rowHeight - cellPadding,
          );
        }

        y -= rowHeight;
      }
      y -= 4;
    }
  }

  return y - pendingAfter;
}

function drawCalloutLeader(
  page: PDFPageT,
  element: WriterElementV2,
  rect: PdfRect,
): void {
  const callout = element.callout;

  if (!callout?.anchorPoint || callout.leaderStyle === 'none') return;

  const border = parseCssColor(callout.leaderColor, {
    r: 0.28,
    g: 0.33,
    b: 0.41,
  });

  const target = nearestRectEdgePoint(callout.anchorPoint, rect);

  page.drawLine({
    start: {
      x: callout.anchorPoint.x,
      y: callout.anchorPoint.y,
    },
    end: {
      x: target.x,
      y: target.y,
    },
    thickness: callout.leaderWidth,
    color: rgb(border.r, border.g, border.b),
  });

  if (callout.leaderStyle === 'arrow') {
    drawArrowHead(page, callout.anchorPoint, target, callout.leaderWidth, border);
  }
}

function drawArrowHead(
  page: PDFPageT,
  anchor: PdfPoint,
  target: PdfPoint,
  width: number,
  color: { r: number; g: number; b: number },
): void {
  const angle = Math.atan2(anchor.y - target.y, anchor.x - target.x);
  const size = Math.max(6, width * 5);
  const p1 = {
    x: anchor.x - Math.cos(angle - Math.PI / 6) * size,
    y: anchor.y - Math.sin(angle - Math.PI / 6) * size,
  };
  const p2 = {
    x: anchor.x - Math.cos(angle + Math.PI / 6) * size,
    y: anchor.y - Math.sin(angle + Math.PI / 6) * size,
  };

  page.drawLine({
    start: anchor,
    end: p1,
    thickness: width,
    color: rgb(color.r, color.g, color.b),
  });

  page.drawLine({
    start: anchor,
    end: p2,
    thickness: width,
    color: rgb(color.r, color.g, color.b),
  });
}

function nearestRectEdgePoint(anchor: PdfPoint, rect: PdfRect): PdfPoint {
  const center = {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };

  const dx = center.x - anchor.x;
  const dy = center.y - anchor.y;

  if (dx === 0 && dy === 0) {
    return {
      x: rect.x,
      y: rect.y + rect.height / 2,
    };
  }

  const halfWidth = rect.width / 2;
  const halfHeight = rect.height / 2;
  const tx = dx === 0 ? Number.POSITIVE_INFINITY : halfWidth / Math.abs(dx);
  const ty = dy === 0 ? Number.POSITIVE_INFINITY : halfHeight / Math.abs(dy);
  const t = Math.min(tx, ty);

  return {
    x: center.x - dx * t,
    y: center.y - dy * t,
  };
}

function normalizeRect(rect: PdfRect): PdfRect {
  const x1 = Math.min(rect.x, rect.x + rect.width);
  const x2 = Math.max(rect.x, rect.x + rect.width);
  const y1 = Math.min(rect.y, rect.y + rect.height);
  const y2 = Math.max(rect.y, rect.y + rect.height);

  return {
    x: x1,
    y: y1,
    width: x2 - x1,
    height: y2 - y1,
  };
}

function parseCssColor(
  value: string | undefined,
  fallback: { r: number; g: number; b: number },
): { r: number; g: number; b: number } {
  if (!value || value === 'transparent') return fallback;

  const hex = cssColorToDocxHex(value);
  if (hex) {
    return {
      r: Number.parseInt(hex.slice(0, 2), 16) / 255,
      g: Number.parseInt(hex.slice(2, 4), 16) / 255,
      b: Number.parseInt(hex.slice(4, 6), 16) / 255,
    };
  }

  return fallback;
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1];

  if (!base64) {
    throw new Error('Invalid image data URL.');
  }

  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/**
 * Register a PDF URI link annotation on the page.
 * Uses the low-level pdf-lib API because the high-level PDFPageT API only
 * exposes widget annotations (form fields).
 */
function registerLinkAnnotation(
  doc: PDFDocumentT,
  link: PendingLinkAnnotation,
  archivalFontMode?: boolean,
): void {
  const { PDFHexString, PDFName, PDFArray } = lib();
  {
    const parsed = new URL(link.url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('Writer PDF link must use HTTP or HTTPS.');
    if (![link.x, link.y, link.width, link.height].every(Number.isFinite) || link.width <= 0 || link.height <= 0) throw new Error('Writer PDF link has invalid bounds.');
    const actionDict = doc.context.obj({
      Type: 'Action',
      S: 'URI',
      URI: PDFHexString.of(Array.from(new TextEncoder().encode(parsed.href), byte => byte.toString(16).padStart(2, '0')).join('')),
    });

    const annotRef = doc.context.register(
      doc.context.obj({
        Type: 'Annot',
        Subtype: 'Link',
        Rect: [link.x, link.y, link.x + link.width, link.y + link.height],
        Border: [0, 0, 0],
        C: [],
        ...(archivalFontMode ? { F: 4 } : {}),
        A: actionDict,
      }),
    );

    const pageDict = link.page.node;
    const existing =
      pageDict.lookupMaybe(PDFName.of('Annots'), PDFArray) ??
      doc.context.obj([]);
    existing.push(annotRef);
    pageDict.set(PDFName.of('Annots'), existing);
  }
}

interface MeasuredFlowCell {
  column: number;
  rowSpan: number;
  colSpan: number;
  text: string;
  style: WriterTableCellStyle;
  lines: string[];
  runs?: TextRun[];
  neededHeight: number;
}
interface MeasuredFlowTable {
  groups: ReturnType<typeof getWriterTableFlowGroups>;
  widths: number[];
  heights: number[];
  rows: MeasuredFlowCell[][];
  header: MeasuredFlowCell[];
  headerHeight: number;
  recoveredTopology?: boolean;
}

async function measureFlowTable(story: WriterElementV2, width = story.rect.width, archivalFontMode?: boolean): Promise<MeasuredFlowTable> {
  if (!isValidWriterTableData(story.tableData)) throw new Error('Table Auto-flow needs a valid Writer table.');
  let data = story.tableData;
  let recoveredTopology = false;
  let groups: ReturnType<typeof getWriterTableFlowGroups>;
  try { groups = getWriterTableFlowGroups(data); }
  catch {
    // Malformed legacy topology is recoverable; never discard covered text or
    // require an additional user review before producing a usable table.
    data = recoverWriterTableDataForLayout(data);
    groups = getWriterTableFlowGroups(data);
    recoveredTopology = true;
  }
  const widths = normalizeWriterTableColumnWidths({ columns: data.columns, totalWidth: width, minColumnWidth: 8 });
  if (widths.some(w => !Number.isFinite(w) || w <= 0) || Math.abs(widths.reduce((sum, w) => sum + w, 0) - width) > .025) {
    throw new Error('The columns do not fit in the Auto-flow table. Widen it or adjust the columns.');
  }
  const lib = await ensurePdfLibLoaded();
  const doc = await lib.PDFDocument.create();
  if (archivalFontMode) doc.registerFontkit(await loadArchivalFontkit());
  const context = createFlowDrawContext(doc, doc.addPage(), story, lib);
  context.archivalFontMode = archivalFontMode;
  const fallbackPadding = story.style.padding ?? 4;
  const fallbackFontSize = story.style.fontSize ?? 9;
  let chars = 0;
  async function measureCell(column: number, rowSpan: number, colSpan: number, text: string, style: WriterTableCellStyle,
    _location: string, runs?: TextRun[]): Promise<MeasuredFlowCell> {
    chars += text.length;
    if (chars > 240000) throw new Error('This Auto-flow table has too much text. Divide it into smaller tables.');
    const width = sumFlattenedTableSpan(widths, column, colSpan);
    if (runs?.length) {
      const { layout } = await measureRichTableCell(context, { text, runs, style, fallbackPadding, fallbackFontSize }, width);
      return { column, rowSpan, colSpan, text, style, runs, lines: [], neededHeight: layout.heightPt + .5 };
    }
    const { padding, fontSize, lines, font } = await measureStyledTableCell(context, { text, style, fallbackPadding, fallbackFontSize }, width);
    if (![padding, fontSize].every(Number.isFinite) || width <= padding * 2 ||
      lines.some(line => measureText(font, line, fontSize) > width - padding * 2 + .025)) {
      // Use the same glyph-aware narrow-cell layout as the fixed overlay.
      const recoveredRuns: TextRun[] = [{text}];
      const {layout}=await measureRichTableCell(context,{text,runs:recoveredRuns,style,fallbackPadding,fallbackFontSize},width);
      return {column,rowSpan,colSpan,text,style,runs:recoveredRuns,lines:[],neededHeight:layout.heightPt+.5};
    }
    return { column, rowSpan, colSpan, text, style, lines, neededHeight: lines.length * fontSize * 1.25 + padding * 2 + .5 };
  }
  const header: MeasuredFlowCell[] = [];
  if (data.hasHeaderRow !== false) {
    for (const [column, def] of data.columns.entries()) {
      header.push(await measureCell(column, 1, 1, def.label ?? def.id, resolveFlattenedHeaderCellStyle(story, data, def), `Header column ${column + 1}`));
    }
  }
  const rows: MeasuredFlowCell[][] = [];
  const heights = data.rows.map(row => Math.max(18, row.height ?? 0));
  for (const [r, row] of data.rows.entries()) {
    const cells: MeasuredFlowCell[] = [];
    for (const [c, cell] of row.cells.entries()) {
      if (cell.mergedInto) continue;
      const block = await measureCell(c, cell.rowSpan ?? 1, cell.colSpan ?? 1, cell.text,
        resolveFlattenedBodyCellStyle(story, data, data.columns[c], cell), `Row ${r + 1}, column ${c + 1}`, cell.runs);
      if (block.rowSpan === 1) heights[r] = Math.max(heights[r], block.neededHeight);
      cells.push(block);
    }
    rows.push(cells);
  }
  // Charge a merged cell's deficit to its last row. Earlier minima and every
  // already satisfied span remain valid. All linked rows stay on one page.
  for (const [r, cells] of rows.entries()) {
    for (const cell of cells) {
      if (cell.rowSpan === 1) continue;
      const current = sumFlattenedTableSpan(heights, r, cell.rowSpan);
      heights[r + cell.rowSpan - 1] += Math.max(0, cell.neededHeight - current);
    }
  }
  return { groups, widths, heights, rows, header, recoveredTopology, headerHeight: header.length ? Math.max(...header.map(c => c.neededHeight), 18) : 0 };
}

function fitMeasuredFlowFrame(data: MeasuredFlowTable, scale: number): MeasuredFlowTable {
  return scale >= 1 ? data : {...data, heights:data.heights.map(h=>h*scale),headerHeight:data.headerHeight*scale};
}

async function drawFlowTableFrame(context: DrawContext, story: WriterElementV2, rect: PdfRect,
  { start, end, data, fitted }: NonNullable<BlankWriterFlowFragment['table']>) {
  drawBoxBackground(context.page, story, rect);
  const columnX = buildFlattenedTableColumnPositions({ startX: rect.x, columnWidths: data.widths });
  const bodyTop = rect.y + rect.height - data.headerHeight;
  const rowBottom = buildFlattenedTableRowBottomPositions({ bodyTopY: bodyTop, rowHeights: data.heights.slice(start, end) });
  async function draw(cell: MeasuredFlowCell, y: number, height: number) {
    await drawStyledTableCell(context, { rect: { x: columnX[cell.column], y, height,
      width: sumFlattenedTableSpan(data.widths, cell.column, cell.colSpan) },
      text: cell.text, style: cell.style, fallbackPadding: story.style.padding ?? 4,
      fallbackFontSize: story.style.fontSize ?? 9, runs: cell.runs, fitFrame:fitted, plannedLines: cell.lines });
  }
  for (const cell of data.header) await draw(cell, bodyTop, data.headerHeight);
  for (let row = start; row < end; row++) {
    for (const cell of data.rows[row]) await draw(cell, rowBottom[row - start + cell.rowSpan - 1],
      sumFlattenedTableSpan(data.heights, row, cell.rowSpan));
  }
}

// TableBox Pro flattening helpers

interface FlattenedTableCellDrawInput {
  rect: PdfRect;
  text: string;
  style: WriterTableCellStyle;
  fallbackPadding: number;
  fallbackFontSize: number;
  plannedLines?: string[];
  runs?: TextRun[];
  fitFrame?: boolean;
}

const tableRunFontKey = (run: TextRun) => JSON.stringify([run.fontFamily, !!run.bold, !!run.italic]);
const printableTableText = (text: string) => text.replace(/\t/g, '    ').replace(/\r/g, '');
async function measureRichTableCell(
  context: DrawContext, input: Omit<FlattenedTableCellDrawInput, 'rect'>, width: number, height?: number,
) {
  const style = { ...input.style, padding: input.style.padding ?? input.fallbackPadding };
  const fonts = new Map<string, PDFFontT>();
  const readings=new Map<string,{run:TextRun;text:string[]}>();
  for(const run of resolvedWriterRuns(input.text,input.runs,style,input.fallbackFontSize)){
    const key=tableRunFontKey(run),prior=readings.get(key);
    if(prior)prior.text.push(run.text);else readings.set(key,{run,text:[run.text]});
  }
  for(const [key,{run,text}] of readings)fonts.set(key,await getFontForStyle(context,{
    fontFamily:run.fontFamily,bold:run.bold,italic:run.italic,
  },false,printableTableText(text.join('\n'))));
  // Embedded fonts use the same numeric units as the layout metric request.
  // A CSS-pixel font size yields a CSS-pixel width; point conversion occurs once.
  const layout = layoutWriterCellText({ text: input.text, runs: input.runs, style,
    widthPt: width, heightPt: height, fallbackSize: input.fallbackFontSize,
    metrics: { width(text, run) {
      const font = fonts.get(tableRunFontKey(run));
      if (!font) return 0;
      return measureText(font, printableTableText(text), (run.size ?? 12) * (run.script && run.script !== 'normal' ? .72 : 1));
    } },
  });
  return { layout, fonts };
}

async function drawRichTableCell(context: DrawContext, input: FlattenedTableCellDrawInput): Promise<void> {
  const rect = input.rect;
  const { layout, fonts } = await measureRichTableCell(context, input, rect.width, rect.height);
  for (const part of layout.parts) {
    const text = printableTableText(part.run.text);
    const font = fonts.get(tableRunFontKey(part.run));
    if (!text || !font || part.sizePt <= 0) continue;
    const x = rect.x + part.xPt;
    const y = rect.y + rect.height - part.yPt - font.heightAtSize(part.sizePt, { descender: false });
    const color = parseCssColor(part.run.color ?? input.style.textColor, { r:.07,g:.09,b:.15 });
    context.page.drawText(text, { x,y, size:part.sizePt, font,color:rgb(color.r,color.g,color.b) });
    if (part.run.underline || part.run.strikethrough) {
      drawFlattenedTableTextDecoration(context.page, { x,y,width:part.widthPt,fontSize:part.sizePt,
        underline:part.run.underline,strikethrough:part.run.strikethrough,color });
    }
  }
}

async function measureStyledTableCell(context: DrawContext, input: Omit<FlattenedTableCellDrawInput, 'rect'>, width: number) {
  const { style } = input;
  const padding = Math.max(0, style.padding ?? input.fallbackPadding);
  const fontSize = Math.max(1, style.fontSize ?? input.fallbackFontSize);
  if (![padding, fontSize].every(Number.isFinite)) throw new Error('Invalid Writer table cell font or padding.');
  const font = await getFontForStyle(context, { fontFamily: style.fontFamily, fontSize, bold: style.bold, italic: style.italic },false,printableTableText(input.text));
  const maxTextWidth = Math.max(1, width - padding * 2);
  const lines = input.plannedLines ?? wrapPlainTextForPdf({ text: input.text, font, fontSize, maxWidth: maxTextWidth });
  return { padding, fontSize, font, maxTextWidth, lines };
}

async function drawStyledTableCell(
  context: DrawContext,
  input: FlattenedTableCellDrawInput,
): Promise<void> {
  const cellRect = input.rect;
  const style = input.style;
  const backgroundColor = style.backgroundColor
    ? parseCssColor(style.backgroundColor, { r: 1, g: 1, b: 1 })
    : null;

  if (backgroundColor) {
    context.page.drawRectangle({
      x: cellRect.x,
      y: cellRect.y,
      width: cellRect.width,
      height: cellRect.height,
      color: rgb(backgroundColor.r, backgroundColor.g, backgroundColor.b),
    });
  }

  drawFlattenedTableCellBorders(context.page, cellRect, style);
  if (input.fitFrame || input.runs?.length) {
    await drawRichTableCell(context, input);
    return;
  }
  const { padding, fontSize, font, maxTextWidth, lines } = await measureStyledTableCell(context, input, cellRect.width);

  const textColor = parseCssColor(style.textColor, {
    r: 0.07,
    g: 0.09,
    b: 0.15,
  });

  const lineHeight = fontSize * 1.25;
  const totalTextHeight = lines.length * lineHeight;
  if (input.plannedLines && totalTextHeight + 2 * padding > cellRect.height + .025) {
    throw new Error('Measured table row does not fit. No partial PDF was exported.');
  }

  const startY = computeFlattenedTableTextStartY({
    cellRect,
    padding,
    lineHeight,
    totalTextHeight,
    verticalAlign: style.verticalAlign,
  });

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const textWidth = measureText(font, line, fontSize);

    const x = computeFlattenedTableTextX({
      cellRect,
      padding,
      textWidth,
      alignment: style.alignment,
    });

    const y = startY - lineIndex * lineHeight;

    if (y < cellRect.y + padding - fontSize) {
      if (input.plannedLines) throw new Error('Measured table row does not fit. No partial PDF was exported.');
      break;
    }

    context.page.drawText(line, {
      x,
      y,
      size: fontSize,
      font,
      color: rgb(textColor.r, textColor.g, textColor.b),
      ...(input.plannedLines ? {} : { maxWidth: maxTextWidth }),
    });

    if (style.underline || style.strikethrough) {
      drawFlattenedTableTextDecoration(context.page, {
        x,
        y,
        width: Math.min(textWidth, maxTextWidth),
        fontSize,
        underline: style.underline,
        strikethrough: style.strikethrough,
        color: textColor,
      });
    }
  }
}

function drawFlattenedTableCellBorders(
  page: PDFPageT,
  rect: PdfRect,
  style: WriterTableCellStyle,
): void {
  const borders = style.borders ?? defaultWriterTableBorders();

  drawFlattenedTableBorderLine(page, {
    border: borders.top,
    x1: rect.x,
    y1: rect.y + rect.height,
    x2: rect.x + rect.width,
    y2: rect.y + rect.height,
  });

  drawFlattenedTableBorderLine(page, {
    border: borders.right,
    x1: rect.x + rect.width,
    y1: rect.y,
    x2: rect.x + rect.width,
    y2: rect.y + rect.height,
  });

  drawFlattenedTableBorderLine(page, {
    border: borders.bottom,
    x1: rect.x,
    y1: rect.y,
    x2: rect.x + rect.width,
    y2: rect.y,
  });

  drawFlattenedTableBorderLine(page, {
    border: borders.left,
    x1: rect.x,
    y1: rect.y,
    x2: rect.x,
    y2: rect.y + rect.height,
  });
}

function drawFlattenedTableBorderLine(
  page: PDFPageT,
  input: {
    border: WriterTableBorder | undefined;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  },
): void {
  const border = input.border;

  if (!border || border.style === 'none' || border.width === 0) {
    return;
  }

  const color = parseCssColor(border.color, {
    r: 0.8,
    g: 0.84,
    b: 0.89,
  });

  const width = Math.max(0.25, border.width ?? 0.5);

  if (border.style === 'dashed' || border.style === 'dotted') {
    drawDashedPdfLine(page, {
      x1: input.x1,
      y1: input.y1,
      x2: input.x2,
      y2: input.y2,
      color,
      width,
      dashLength: border.style === 'dotted' ? width : 4,
      gapLength: border.style === 'dotted' ? width * 2 : 3,
    });
    return;
  }

  if (border.style === 'double') {
    drawDoublePdfLine(page, {
      x1: input.x1,
      y1: input.y1,
      x2: input.x2,
      y2: input.y2,
      color,
      width,
    });
    return;
  }

  page.drawLine({
    start: {
      x: input.x1,
      y: input.y1,
    },
    end: {
      x: input.x2,
      y: input.y2,
    },
    thickness: width,
    color: rgb(color.r, color.g, color.b),
  });
}

function drawDashedPdfLine(
  page: PDFPageT,
  input: {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    color: { r: number; g: number; b: number };
    width: number;
    dashLength: number;
    gapLength: number;
  },
): void {
  const dx = input.x2 - input.x1;
  const dy = input.y2 - input.y1;
  const length = Math.sqrt(dx * dx + dy * dy);

  if (length <= 0) return;

  const unitX = dx / length;
  const unitY = dy / length;
  let cursor = 0;

  while (cursor < length) {
    const segmentEnd = Math.min(length, cursor + input.dashLength);

    page.drawLine({
      start: {
        x: input.x1 + unitX * cursor,
        y: input.y1 + unitY * cursor,
      },
      end: {
        x: input.x1 + unitX * segmentEnd,
        y: input.y1 + unitY * segmentEnd,
      },
      thickness: input.width,
      color: rgb(input.color.r, input.color.g, input.color.b),
    });

    cursor += input.dashLength + input.gapLength;
  }
}

function drawDoublePdfLine(
  page: PDFPageT,
  input: {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    color: { r: number; g: number; b: number };
    width: number;
  },
): void {
  const dx = input.x2 - input.x1;
  const dy = input.y2 - input.y1;
  const length = Math.sqrt(dx * dx + dy * dy);

  if (length <= 0) return;

  const normalX = -dy / length;
  const normalY = dx / length;
  const offset = Math.max(1, input.width * 1.5);

  for (const direction of [-1, 1]) {
    page.drawLine({
      start: {
        x: input.x1 + normalX * offset * direction,
        y: input.y1 + normalY * offset * direction,
      },
      end: {
        x: input.x2 + normalX * offset * direction,
        y: input.y2 + normalY * offset * direction,
      },
      thickness: Math.max(0.25, input.width / 2),
      color: rgb(input.color.r, input.color.g, input.color.b),
    });
  }
}

function drawFlattenedTableTextDecoration(
  page: PDFPageT,
  input: {
    x: number;
    y: number;
    width: number;
    fontSize: number;
    underline?: boolean;
    strikethrough?: boolean;
    color: { r: number; g: number; b: number };
  },
): void {
  if (input.underline) {
    page.drawLine({
      start: {
        x: input.x,
        y: input.y - 1,
      },
      end: {
        x: input.x + input.width,
        y: input.y - 1,
      },
      thickness: Math.max(0.35, input.fontSize / 18),
      color: rgb(input.color.r, input.color.g, input.color.b),
    });
  }

  if (input.strikethrough) {
    page.drawLine({
      start: {
        x: input.x,
        y: input.y + input.fontSize * 0.35,
      },
      end: {
        x: input.x + input.width,
        y: input.y + input.fontSize * 0.35,
      },
      thickness: Math.max(0.35, input.fontSize / 18),
      color: rgb(input.color.r, input.color.g, input.color.b),
    });
  }
}

function resolveFlattenedHeaderCellStyle(
  element: WriterElementV2,
  tableData: WriterTableData,
  column: WriterTableColumn,
): WriterTableCellStyle {
  return mergeFlattenedTableCellStyles(
    elementStyleToTableCellStyle(element),
    tableData.defaultCellStyle,
    column.style,
    {
      bold: true,
      alignment: 'center',
      verticalAlign: 'middle',
      backgroundColor: '#F1F5F9',
      padding: 6,
      borders: defaultWriterTableBorders(),
    },
    tableData.headerCellStyle,
  );
}

function resolveFlattenedBodyCellStyle(
  element: WriterElementV2,
  tableData: WriterTableData,
  column: WriterTableColumn,
  cell: WriterTableCell | undefined,
): WriterTableCellStyle {
  return mergeFlattenedTableCellStyles(
    elementStyleToTableCellStyle(element),
    {
      alignment: 'left',
      verticalAlign: 'top',
      padding: 4,
      borders: defaultWriterTableBorders(),
    },
    tableData.defaultCellStyle,
    column.style,
    cell?.style,
  );
}

function elementStyleToTableCellStyle(
  element: WriterElementV2,
): WriterTableCellStyle {
  return {
    fontFamily: element.style.fontFamily,
    fontSize: element.style.fontSize,
    textColor: element.style.textColor,
  };
}

function mergeFlattenedTableCellStyles(
  ...styles: Array<WriterTableCellStyle | undefined>
): WriterTableCellStyle {
  const result: WriterTableCellStyle = {};

  for (const style of styles) {
    if (!style) continue;

    result.alignment = style.alignment ?? result.alignment;
    result.verticalAlign = style.verticalAlign ?? result.verticalAlign;
    result.fontFamily = style.fontFamily ?? result.fontFamily;
    result.fontSize = style.fontSize ?? result.fontSize;
    result.textColor = style.textColor ?? result.textColor;
    result.bold = style.bold ?? result.bold;
    result.italic = style.italic ?? result.italic;
    result.underline = style.underline ?? result.underline;
    result.strikethrough = style.strikethrough ?? result.strikethrough;
    result.backgroundColor = style.backgroundColor ?? result.backgroundColor;
    result.padding = style.padding ?? result.padding;
    result.borders = mergeFlattenedTableBorders(result.borders, style.borders);
  }

  return result;
}

function mergeFlattenedTableBorders(
  base: WriterTableCellStyle['borders'],
  next: WriterTableCellStyle['borders'],
): WriterTableCellStyle['borders'] {
  if (!base && !next) return undefined;

  return {
    top: next?.top ?? base?.top,
    right: next?.right ?? base?.right,
    bottom: next?.bottom ?? base?.bottom,
    left: next?.left ?? base?.left,
  };
}

function defaultWriterTableBorders(): NonNullable<WriterTableCellStyle['borders']> {
  const border: WriterTableBorder = {
    style: 'single',
    color: '#CBD5E1',
    width: 0.5,
  };

  return {
    top: border,
    right: border,
    bottom: border,
    left: border,
  };
}

function normalizeWriterTableColumnWidths(input: {
  columns: WriterTableColumn[];
  totalWidth: number;
  minColumnWidth: number;
}): number[] {
  return fitFrameTracks(input.columns.map(column=>column.width),input.totalWidth,input.minColumnWidth);
}

function isValidWriterTableData(
  tableData: WriterTableData | undefined,
): tableData is WriterTableData {
  return !!tableData
    && Array.isArray(tableData.columns)
    && tableData.columns.length > 0
    && Array.isArray(tableData.rows);
}

function wrapPlainTextForPdf(input: {
  text: string;
  font: PDFFontT;
  fontSize: number;
  maxWidth: number;
}): string[] {
  const paragraphs = input.text.replace(/\t/g, '    ').split(/\r\n?|\n/);
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    const words = paragraph.split(/(\s+)/).filter((part) => part.length > 0);

    let current = '';

    for (const word of words) {
      const candidate = current ? `${current}${word}` : word;
      const candidateWidth = measureText(input.font, candidate, input.fontSize);

      if (candidateWidth <= input.maxWidth || current.length === 0) {
        current = candidate;
        continue;
      }

      lines.push(current.trimEnd());
      current = word.trimStart();
    }

    lines.push(current);
  }

  return lines.length > 0 ? lines : [''];
}

function computeFlattenedTableTextX(input: {
  cellRect: PdfRect;
  padding: number;
  textWidth: number;
  alignment: WriterTableCellStyle['alignment'];
}): number {
  const left = input.cellRect.x + input.padding;
  const right = input.cellRect.x + input.cellRect.width - input.padding;
  const availableWidth = Math.max(1, right - left);

  if (input.alignment === 'center') {
    return left + Math.max(0, (availableWidth - input.textWidth) / 2);
  }

  if (input.alignment === 'right') {
    return right - Math.min(input.textWidth, availableWidth);
  }

  return left;
}

function computeFlattenedTableTextStartY(input: {
  cellRect: PdfRect;
  padding: number;
  lineHeight: number;
  totalTextHeight: number;
  verticalAlign: WriterTableCellStyle['verticalAlign'];
}): number {
  const topY = input.cellRect.y + input.cellRect.height - input.padding - input.lineHeight * 0.8;
  const bottomY = input.cellRect.y + input.padding;

  if (input.verticalAlign === 'middle') {
    const centerY = input.cellRect.y + input.cellRect.height / 2;
    return centerY + input.totalTextHeight / 2 - input.lineHeight * 0.8;
  }

  if (input.verticalAlign === 'bottom') {
    return bottomY + input.totalTextHeight - input.lineHeight * 0.8;
  }

  return topY;
}

function buildFlattenedTableColumnPositions(input: {
  startX: number;
  columnWidths: number[];
}): number[] {
  const positions: number[] = [];
  let x = input.startX;

  for (const width of input.columnWidths) {
    positions.push(x);
    x += width;
  }

  return positions;
}

function buildFlattenedTableRowBottomPositions(input: {
  bodyTopY: number;
  rowHeights: number[];
}): number[] {
  const positions: number[] = [];
  let topY = input.bodyTopY;

  for (const height of input.rowHeights) {
    const bottomY = topY - height;
    positions.push(bottomY);
    topY = bottomY;
  }

  return positions;
}

function sumFlattenedTableSpan(
  values: number[],
  startIndex: number,
  span: number,
): number {
  let total = 0;

  for (let index = startIndex; index < startIndex + span; index += 1) {
    total += values[index] ?? 0;
  }

  return total;
}
