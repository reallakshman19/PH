import { formatWriterFooter, writerFooterAppearance, WRITER_FOOTER_BOTTOM, WRITER_FOOTER_MIN_BOTTOM_MARGIN } from '../writerRunningFooter';
import { normalizeWriterRunningHeader, writerHeaderAppearance, writerHeaderBounds, WRITER_HEADER_TOP, WRITER_HEADER_FONT_SIZE, WRITER_HEADER_RULE_Y, WRITER_HEADER_RULE_COLOR } from '../writerRunningHeader';
import { assertWriterOutputSnapshotCurrent, materializeWriterOutputSource, type WriterOutputSnapshot } from './writerOutputSnapshot';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import {
  exportFlattenedWriterPdf,
  planBlankWriterFlow,
  drawBlankWriterFlowIntoDocument,
  type FlattenWriterExportInput,
  type FlattenWriterExportResult,
} from './flattenedPdfExport';
import { useWriterV2Store } from '../writerV2Store';
import type { WriterDocumentMetaV2, WriterPageSetupV2, WriterPageTemplateOptions } from '../types';
import {
  calculateCornellLayout,
  calculateDotGridPoints,
  calculateGridLines,
  calculateMusicStaffs,
  calculateRuledLines,
  resolvePageTemplate,
} from '../templates/pageTemplates';
import {
  createDefaultExportWorkerClient,
  type ExportWorkerClient,
} from '@/core/export/exportWorkerClient';

export interface ExportCurrentWriterPdfInput {
  snapshot?: WriterOutputSnapshot;
  /** A caller may provide the already flattened native base alongside a captured Writer snapshot. */
  pdfBytes?: Uint8Array | null;
  /**
   * Force main-thread (false) or worker (true) execution. Defaults to
   * `typeof Worker !== 'undefined'` — real browsers offload to the export
   * worker automatically; environments without a Worker implementation
   * (e.g. this test suite's jsdom environment) fall back to the direct
   * main-thread path with no behavior change.
   */
  useWorker?: boolean;
  workerClient?: Pick<ExportWorkerClient, 'flattenPdf'>;
}

export async function exportCurrentWriterPdf(
  input: ExportCurrentWriterPdfInput = {},
): Promise<Uint8Array> {
  const snapshot = input.snapshot;
  const state = snapshot?.owner.writer ?? useWriterV2Store.getState();
  if (snapshot) assertWriterOutputSnapshotCurrent(snapshot);
  const source = input.pdfBytes ?? (snapshot ? await materializeWriterOutputSource(snapshot) : null);
  const meta = snapshot?.documentMeta ?? state.documentMeta;
  const elements = snapshot?.elements ?? state.elements;
  if (!source && meta?.mode === 'blankDocument') {
    const footer = writerFooterAppearance(meta.pageSetup);
    if ((footer.text || footer.pageNumbers)
      && elements.some(e => !e.hidden && e.rect.y < WRITER_FOOTER_MIN_BOTTOM_MARGIN - .025)) {
      throw new Error('Writer content enters the footer area. Move it above the bottom margin or disable the footer before exporting.');
    }
  }
  const flow = !source && meta ? await planBlankWriterFlow(meta, elements) : null;
  const sourcePdfBytes = source ?? await createBlankDocumentPdfBytes(flow && meta ? { ...meta, pageCount: flow.pageCount } : meta);

  const flattenInput: FlattenWriterExportInput = {
    pdfBytes: sourcePdfBytes,
    elements: flow ? elements.filter(element => element.id !== flow.story.id) : elements,
    assets: state.assetRecords,
  };

  const shouldUseWorker = input.useWorker ?? typeof Worker !== 'undefined';

  const result = shouldUseWorker
    ? await runFlattenPdfViaWorker(flattenInput, input.workerClient)
    : await exportFlattenedWriterPdf(flattenInput);

  let bytes = result.bytes;
  if (flow) {
    const { PDFDocument } = await pdfLib();
    const doc = await PDFDocument.load(bytes);
    await drawBlankWriterFlowIntoDocument(doc, flow);
    bytes = await doc.save();
  }
  if (snapshot) assertWriterOutputSnapshotCurrent(snapshot);
  return bytes;
}

async function runFlattenPdfViaWorker(
  payload: FlattenWriterExportInput,
  injectedClient: Pick<ExportWorkerClient, 'flattenPdf'> | undefined,
): Promise<FlattenWriterExportResult> {
  if (injectedClient) {
    return injectedClient.flattenPdf(payload);
  }

  const client = createDefaultExportWorkerClient();
  try {
    return await client.flattenPdf(payload);
  } finally {
    client.dispose();
  }
}

export async function createBlankDocumentPdfBytes(
  customMeta?: WriterDocumentMetaV2 | null,
): Promise<Uint8Array> {
  const meta = customMeta ?? useWriterV2Store.getState().documentMeta;

  if (meta?.mode !== 'blankDocument') {
    throw new Error('No PDF bytes were provided for flattened Writer PDF export.');
  }

  const { PDFDocument } = await pdfLib();
  const doc = await PDFDocument.create();
  const pageCount = Math.max(1, Math.floor(meta.pageCount));
  const background = await cssHexToPdfRgb(meta.pageSetup.backgroundColor ?? '#ffffff');

  const runningHeader = normalizeWriterRunningHeader(meta.pageSetup.runningHeader);
  const footerAppearance = writerFooterAppearance(meta.pageSetup);
  const hasFooter = Boolean(footerAppearance.text || footerAppearance.pageNumbers);
  const font = runningHeader || hasFooter ? await embedWriterPageAdornmentFont(doc) : null;
  const header = runningHeader && font ? await prepareRunningHeader(font, meta.pageSetup, runningHeader) : null;
  const footerColor = hasFooter ? await cssHexToPdfRgb(WRITER_HEADER_RULE_COLOR) : null;
  const footerBounds = writerHeaderBounds(meta.pageSetup);

  for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
    const page = doc.addPage([meta.pageSetup.width, meta.pageSetup.height]);

    if (background) {
      page.drawRectangle({
        x: 0,
        y: 0,
        width: meta.pageSetup.width,
        height: meta.pageSetup.height,
        color: background,
        borderWidth: 0,
      });
    }

    const template = resolvePageTemplate(meta.pageSetup, pageIndex);
    if (template.kind !== 'blank') {
      await drawTemplateToPdfPage(page, meta.pageSetup, template);
    }

    if (header) {
      const { font, text, color, x, left, right, ruleColor } = header;
      page.drawText(text, {
        x, y: meta.pageSetup.height - WRITER_HEADER_TOP - WRITER_HEADER_FONT_SIZE,
        size: WRITER_HEADER_FONT_SIZE, font, color,
      });
      if (ruleColor) page.drawLine({
        start: { x: left, y: meta.pageSetup.height - WRITER_HEADER_RULE_Y },
        end: { x: right, y: meta.pageSetup.height - WRITER_HEADER_RULE_Y },
        thickness: 0.75, color: ruleColor,
      });
    }
    if (hasFooter && font && footerColor) {
      const text = formatWriterFooter(meta.pageSetup, pageIndex, pageCount);
      const textWidth = measurePageAdornment(font, text, footerBounds.width, 'footer');
      page.drawText(text, {
        x: alignedPageAdornmentX(footerBounds, textWidth, footerAppearance.alignment),
        y: WRITER_FOOTER_BOTTOM + 2, size: WRITER_HEADER_FONT_SIZE, font, color: footerColor,
      });
    }
  }

  return await doc.save();
}

async function embedWriterPageAdornmentFont(doc: import('pdf-lib').PDFDocument) {
  const [{ loadArchivalFontkit }, { loadArchivalFontAsset }] = await Promise.all([
    import('@/core/pdfa/lazyFontkit'),
    import('@/core/pdfa/assets/archivalFontBundle'),
  ]);
  doc.registerFontkit(await loadArchivalFontkit());
  return doc.embedFont(loadArchivalFontAsset('sansRegular'), { subset: true });
}

function measurePageAdornment(font: import('pdf-lib').PDFFont, text: string, available: number, kind: 'header' | 'footer') {
  const characters = new Set(font.getCharacterSet());
  if ([...text].some(character => !characters.has(character.codePointAt(0)!))) {
    throw new Error(`The running ${kind} has characters that the PDF font cannot render. Update it in Page setup before exporting.`);
  }
  const textWidth = font.widthOfTextAtSize(text, WRITER_HEADER_FONT_SIZE);
  if (textWidth > available) {
    throw new Error(`The running ${kind} is too wide for this page. Shorten it or widen the page in Page setup before exporting.`);
  }
  return textWidth;
}

function alignedPageAdornmentX(bounds: { left: number; width: number }, textWidth: number, alignment: 'left'|'center'|'right') {
  const extra = bounds.width - textWidth;
  return bounds.left + (alignment === 'center' ? extra / 2 : alignment === 'right' ? extra : 0);
}

async function prepareRunningHeader(font: import('pdf-lib').PDFFont, setup: WriterPageSetupV2, text: string) {
  const bounds = writerHeaderBounds(setup);
  const textWidth = measurePageAdornment(font, text, bounds.width, 'header');
  const color = await cssHexToPdfRgb(WRITER_HEADER_RULE_COLOR);
  const appearance = writerHeaderAppearance(setup);
  const x = alignedPageAdornmentX(bounds, textWidth, appearance.alignment);
  const ruleColor = appearance.rule ? await cssHexToPdfRgb(appearance.ruleColor) : null;
  return { ...bounds, font, text, color: color!, x, ruleColor };
}

type PDFPageT = import('pdf-lib').PDFPage;

async function drawTemplateToPdfPage(
  page: PDFPageT,
  pageSetup: WriterPageSetupV2,
  template: WriterPageTemplateOptions,
) {
  if (template.kind === 'blank') {
    return;
  }

  const { width, height, marginTop, marginBottom, marginLeft, marginRight } = pageSetup;
  const strokeColor = await cssHexToPdfRgb(template.lineColor ?? '#cbd5e1');
  const marginColor = template.marginLineColor ? await cssHexToPdfRgb(template.marginLineColor) : strokeColor;
  const thickness = template.lineWidth ?? 0.75;

  const toPdfY = (topDownY: number) => height - topDownY;

  switch (template.kind) {
    case 'ruled': {
      const geometry = calculateRuledLines(width, height, marginTop, marginBottom, marginLeft, marginRight, template);
      if (strokeColor) {
        for (const line of geometry.lines) {
          page.drawLine({
            start: { x: line.x1, y: toPdfY(line.y1) },
            end: { x: line.x2, y: toPdfY(line.y2) },
            thickness,
            color: strokeColor,
          });
        }
      }
      if (geometry.marginLine && marginColor) {
        page.drawLine({
          start: { x: geometry.marginLine.x1, y: toPdfY(geometry.marginLine.y1) },
          end: { x: geometry.marginLine.x2, y: toPdfY(geometry.marginLine.y2) },
          thickness: 1,
          color: marginColor,
        });
      }
      break;
    }

    case 'grid': {
      const geometry = calculateGridLines(width, height, marginTop, marginBottom, marginLeft, marginRight, template, true);
      if (strokeColor) {
        for (const line of geometry.horizontalLines) {
          page.drawLine({
            start: { x: line.x1, y: toPdfY(line.y1) },
            end: { x: line.x2, y: toPdfY(line.y2) },
            thickness,
            color: strokeColor,
          });
        }
        for (const line of geometry.verticalLines) {
          page.drawLine({
            start: { x: line.x1, y: toPdfY(line.y1) },
            end: { x: line.x2, y: toPdfY(line.y2) },
            thickness,
            color: strokeColor,
          });
        }
      }
      break;
    }

    case 'dot-grid': {
      const points = calculateDotGridPoints(width, height, marginTop, marginBottom, marginLeft, marginRight, template, true);
      const dotRadius = Math.max(0.5, (template.dotSize ?? 1.5) / 2);
      if (strokeColor) {
        for (const pt of points) {
          page.drawCircle({
            x: pt.x,
            y: toPdfY(pt.y),
            size: dotRadius,
            color: strokeColor,
          });
        }
      }
      break;
    }

    case 'cornell': {
      const geometry = calculateCornellLayout(width, height, marginTop, marginBottom, marginLeft, marginRight, template);
      const dividerColor = marginColor ?? strokeColor;
      if (dividerColor) {
        page.drawLine({
          start: { x: geometry.headerLine.x1, y: toPdfY(geometry.headerLine.y1) },
          end: { x: geometry.headerLine.x2, y: toPdfY(geometry.headerLine.y2) },
          thickness: 1.25,
          color: dividerColor,
        });
        page.drawLine({
          start: { x: geometry.summaryLine.x1, y: toPdfY(geometry.summaryLine.y1) },
          end: { x: geometry.summaryLine.x2, y: toPdfY(geometry.summaryLine.y2) },
          thickness: 1.25,
          color: dividerColor,
        });
        page.drawLine({
          start: { x: geometry.cueDividerLine.x1, y: toPdfY(geometry.cueDividerLine.y1) },
          end: { x: geometry.cueDividerLine.x2, y: toPdfY(geometry.cueDividerLine.y2) },
          thickness: 1.25,
          color: dividerColor,
        });
      }
      if (strokeColor) {
        for (const line of geometry.ruledLines) {
          page.drawLine({
            start: { x: line.x1, y: toPdfY(line.y1) },
            end: { x: line.x2, y: toPdfY(line.y2) },
            thickness,
            color: strokeColor,
          });
        }
      }
      break;
    }

    case 'music-staff': {
      const staffs = calculateMusicStaffs(width, height, marginTop, marginBottom, marginLeft, marginRight, template);
      if (strokeColor) {
        for (const staff of staffs) {
          for (const line of staff.lines) {
            page.drawLine({
              start: { x: line.x1, y: toPdfY(line.y1) },
              end: { x: line.x2, y: toPdfY(line.y2) },
              thickness,
              color: strokeColor,
            });
          }
        }
      }
      break;
    }
  }
}

export async function cssHexToPdfRgb(color: string) {
  const trimmed = color.trim();
  const match = /^#?([0-9a-f]{6})$/i.exec(trimmed);

  if (!match) {
    return null;
  }

  const value = match[1];
  const red = Number.parseInt(value.slice(0, 2), 16) / 255;
  const green = Number.parseInt(value.slice(2, 4), 16) / 255;
  const blue = Number.parseInt(value.slice(4, 6), 16) / 255;

  const { rgb } = await pdfLib();
  return rgb(red, green, blue);
}
