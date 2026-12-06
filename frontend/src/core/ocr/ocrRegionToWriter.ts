import { recoverOcrTableForInsertion } from './ocrTableFallback';
import { importOcrTable } from './ocrTableImport';
import { assertOcrOutput } from './ocrOutputPolicy';
import type {
  WriterElementV2,
  WriterTableData,
  WriterReviewMetadata,
} from '../writer-v2/types';
import type {
  OcrAnyBlock,
  OcrTableBlock,
} from './types';
import type {
  OcrRegionResult,
} from './ocrRegionModel';

export type OcrRegionWriterOutputMode =
  | 'richTextBox'
  | 'richNote'
  | 'reviewLabel'
  | 'tableBox';

export interface OcrRegionToWriterOptions {
  outputMode: OcrRegionWriterOutputMode;
  now?: string;

  /**
   * For table OCR: use first OCR table row as column labels.
   */
  useFirstRowAsHeader?: boolean;

  /**
   * For text OCR: advisory confidence threshold; recognized text is retained.
   */
  minConfidence?: number;
}

export interface OcrRegionToWriterResult {
  element: WriterElementV2 | null;
  diagnostics: Array<{
    level: 'info' | 'warning' | 'error';
    code:
      | 'NO_OCR_TEXT'
      | 'NO_OCR_TABLE'
      | 'UNSUPPORTED_OUTPUT_MODE'
      | 'OCR_REGION_CONVERTED';
    message: string;
  }>;
}

export function ocrRegionResultToWriterElement(
  regionResult: OcrRegionResult,
  options: OcrRegionToWriterOptions,
): OcrRegionToWriterResult {
  assertOcrOutput({engineId:regionResult.recognitionEngineId??'',diagnostics:regionResult.diagnostics,pages:[regionResult.pageResult]});
  if (options.outputMode === 'tableBox') {
    return ocrRegionResultToTableBox(regionResult, options);
  }

  return ocrRegionResultToTextElement(regionResult, options);
}

export function ocrTableBlockToWriterTableData(
  tableBlock: OcrTableBlock,
  options: {
    useFirstRowAsHeader?: boolean;
  } = {},
): WriterTableData {
  return importOcrTable(tableBlock,{useFirstRowAsHeader:options.useFirstRowAsHeader??true}).data;
}

function ocrRegionResultToTextElement(
  regionResult: OcrRegionResult,
  options: OcrRegionToWriterOptions,
): OcrRegionToWriterResult {
  const minConfidence = options.minConfidence ?? 0;
  const blocks = regionResult.blocks.filter((block) =>
    block.type !== 'table',
  );

  const lowConfidenceCount=blocks.filter(block=>(block.confidence??0)<minConfidence).length;
  const text = blocks.length > 0
    ? blocks.map((block) => block.text).filter(Boolean).join('\n').trim()
    : regionResult.text.trim();

  if (!text) {
    return {
      element: null,
      diagnostics: [
        {
          level: 'warning',
          code: 'NO_OCR_TEXT',
          message: 'OCR region did not contain text suitable for Writer conversion.',
        },
      ],
    };
  }

  const now = options.now ?? new Date().toISOString();
  const type = options.outputMode;

  if (
    type !== 'richTextBox'
    && type !== 'richNote'
    && type !== 'reviewLabel'
  ) {
    return {
      element: null,
      diagnostics: [
        {
          level: 'error',
          code: 'UNSUPPORTED_OUTPUT_MODE',
          message: `Unsupported OCR text output mode: ${type}`,
        },
      ],
    };
  }

  const element: WriterElementV2 = {
    id: `ocr-${type}-${regionResult.region.id}`,
    documentFingerprint: regionResult.region.documentFingerprint,
    ...(regionResult.region.pageId ? { pageId: regionResult.region.pageId } : {}),
    pageIndex: regionResult.region.pageIndex,
    type,
    rect: regionResult.region.bbox,
    plainText: text,
    style: createDefaultWriterStyle(type),
    review: type === 'reviewLabel'
      ? ({
          status: 'open',
          priority: 'medium',
          category: 'ocr',
          comment: text,
          commentId: `ocr-comment-${regionResult.region.id}`,
          createdAt: now,
          updatedAt: now,
        } as unknown as WriterReviewMetadata)
      : undefined,
    createdAt: now,
    updatedAt: now,
    locked: false,
    hidden: false,
  };

  return {
    element,
    diagnostics: [
      {
        level: 'info',
        code: 'OCR_REGION_CONVERTED',
        message: `OCR region converted to ${type}.`,
      },
      ...(lowConfidenceCount?[{level:'warning' as const,code:'OCR_REGION_CONVERTED' as const,message:lowConfidenceCount+' low-confidence block(s) retained as editable text.'}]:[]),
    ],
  };
}

function ocrRegionResultToTableBox(
  regionResult: OcrRegionResult,
  options: OcrRegionToWriterOptions,
): OcrRegionToWriterResult {
  const tableBlock = findBestTableBlock(regionResult.blocks);
  const fallback = !tableBlock?.rows?.some(row=>row.cells.length) ? recoverOcrTableForInsertion({
    id:regionResult.region.id,pageIndex:regionResult.region.pageIndex,rect:regionResult.region.bbox,
    words:regionResult.pageResult.words??[],viewportTransform:regionResult.pageResult.viewportTransform,
    text:tableBlock?.text??regionResult.text,
  }) : undefined;
  const source= fallback?.block ?? tableBlock!;
  const imported=importOcrTable(source,{
    useFirstRowAsHeader:!fallback&&(options.useFirstRowAsHeader??true),
    viewportTransform:fallback?undefined:regionResult.pageResult.viewportTransform,
  });

  const now = options.now ?? new Date().toISOString();

  const element: WriterElementV2 = {
    id: `ocr-tableBox-${regionResult.region.id}`,
    documentFingerprint: regionResult.region.documentFingerprint,
    ...(regionResult.region.pageId ? {pageId:regionResult.region.pageId}:{}),
    pageIndex: regionResult.region.pageIndex,
    type: 'tableBox',
    rect: regionResult.region.bbox,
    plainText: source.text,
    tableData: imported.data,
    style: createDefaultWriterStyle('tableBox'),
    createdAt: now,
    updatedAt: now,
    locked: false,
    hidden: false,
  };

  return {
    element,
    diagnostics: [
      {
        level: 'info',
        code: 'OCR_REGION_CONVERTED',
        message: 'OCR region converted to tableBox.',
      },
      ...[...(fallback?.warnings??[]),...imported.warnings].map(message=>({level:'warning' as const,code:'NO_OCR_TABLE' as const,message})),
    ],
  };
}

function findBestTableBlock(
  blocks: OcrAnyBlock[],
): OcrTableBlock | null {
  const tables = blocks.filter((block): block is OcrTableBlock =>
    block.type === 'table',
  );

  if (tables.length === 0) {
    return null;
  }

  return [...tables].sort((a, b) => {
    const confidenceDelta = (b.confidence ?? 0) - (a.confidence ?? 0);
    if (confidenceDelta !== 0) return confidenceDelta;

    return b.rows.length - a.rows.length;
  })[0];
}

function createDefaultWriterStyle(
  type: WriterElementV2['type'],
): WriterElementV2['style'] {
  if (type === 'reviewLabel') {
    return {
      zIndex: 20,
      fontFamily: 'Aptos',
      fontSize: 10,
      textColor: '#92400E',
      backgroundColor: '#FEF3C7',
      borderColor: '#F59E0B',
      borderWidth: 1,
      padding: 6,
      opacity: 1,
    };
  }

  if (type === 'richNote') {
    return {
      zIndex: 20,
      fontFamily: 'Aptos',
      fontSize: 11,
      textColor: '#1E293B',
      backgroundColor: '#F8FAFC',
      borderColor: '#CBD5E1',
      borderWidth: 1,
      padding: 8,
      opacity: 1,
    };
  }

  if (type === 'tableBox') {
    return {
      zIndex: 10,
      fontFamily: 'Aptos',
      fontSize: 10,
      textColor: '#111827',
      backgroundColor: '#FFFFFF',
      borderColor: '#CBD5E1',
      borderWidth: 1,
      padding: 0,
      opacity: 1,
    };
  }

  return {
    zIndex: 10,
    fontFamily: 'Aptos',
    fontSize: 11,
    textColor: '#111827',
    backgroundColor: 'transparent',
    borderColor: 'transparent',
    borderWidth: 0,
    padding: 4,
    opacity: 1,
  };
}
