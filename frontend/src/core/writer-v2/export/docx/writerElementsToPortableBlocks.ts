import { throwIfAborted } from '../../../cancellation/operationCancellation';
import type { WriterElementV2 } from '../../types';
import { editorStateToPdfBlocks } from '../richTextRenderer';
import { WRITER_HEADING_SIZE } from '../../editor/writerHeadingTypography';
import type {
  PortableExportBlock,
  PortableTextStyle,
  WriterDocxExportDiagnostic,
  WriterDocxPortableBlockResult,
} from './types';
import { createWriterDocxDiagnostic, hasFatalDocxDiagnostics } from './diagnostics';
import { pdfBlocksToPortableBlocks } from './pdfBlocksToPortableBlocks';
import { sortWriterElementsForDocx } from './sortWriterElementsForDocx';
import { tableDataToPortableBlock } from './tableDataToPortableBlocks';

const WRITER_TEXT_ELEMENT_TYPES = new Set<WriterElementV2['type']>([
  'richTextBox',
  'textCallout',
  'reviewLabel',
  'textStamp',
  'richNote',
]);

export function writerElementsToPortableBlocks(
  elements: WriterElementV2[],
  authoredBlankPageCount?: number,
  sourcePageCount?:number,
): WriterDocxPortableBlockResult {
  const steps=projectWriterElements(elements,authoredBlankPageCount,sourcePageCount);
  let step=steps.next();while(!step.done)step=steps.next();return step.value;
}
export async function writerElementsToPortableBlocksAsync(elements:WriterElementV2[],authoredBlankPageCount?:number,sourcePageCount?:number,signal?:AbortSignal){
  throwIfAborted(signal,'project Word content');
  const steps=projectWriterElements(elements,authoredBlankPageCount,sourcePageCount);
  let step=steps.next();
  while(!step.done){
    await new Promise<void>(resolve=>setTimeout(resolve,0));
    throwIfAborted(signal,'project Word pages');
    step=steps.next();
  }
  return step.value;
}
function* projectWriterElements(elements:WriterElementV2[],authoredBlankPageCount?:number,sourcePageCount?:number):Generator<void,WriterDocxPortableBlockResult,void>{
  if (authoredBlankPageCount !== undefined &&
    (!Number.isSafeInteger(authoredBlankPageCount) || authoredBlankPageCount < 1 || authoredBlankPageCount > 1000
      || elements.some(e => !e.hidden && (!Number.isSafeInteger(e.pageIndex) || e.pageIndex < 0 || e.pageIndex >= authoredBlankPageCount)))) {
    throw new Error('Cannot export the authored Word pages: verify the page count (1–1,000) and that each visible object is on an authored page.');
  }
  const preservedPageCount=authoredBlankPageCount??sourcePageCount;
  const diagnostics: WriterDocxExportDiagnostic[] = [];
  const blocks: PortableExportBlock[] = [];

  const visibleElements = elements.filter((element) => {
    if (!element.hidden) return true;

    diagnostics.push(
      createWriterDocxDiagnostic(
        'info',
        'HIDDEN_ELEMENT_SKIPPED',
        'Hidden Writer element skipped during DOCX export.',
        element,
      ),
    );

    return false;
  });

  if (visibleElements.length === 0) {
    diagnostics.push({
      level: 'info',
      code: 'EMPTY_DOCUMENT',
      message: 'No visible Writer V2 elements were available for DOCX export.',
    });

    blocks.push({
      type: 'paragraph',
      children: [{ text: '', style: {} }],
    });

    for (let page = 1; page < (preservedPageCount ?? 1); page++) {
      blocks.push({ type: 'pageBreak', fromPageIndex: page - 1, toPageIndex: page });
    }
    if ((preservedPageCount ?? 1) > 1) blocks.push(lastEmptyPageAnchor());

    return {
      blocks,
      diagnostics,
      exportedElementCount: 0,
      skippedHiddenElementCount: elements.length,
      fatal: false,
    };
  }

  const isBlankWriter = preservedPageCount !== undefined;
  let previousPageIndex: number | null = isBlankWriter ? 0 : null;
  let hasContent = false;
  for (const element of sortWriterElementsForDocx(visibleElements)) {
    const changedPage = previousPageIndex !== null && previousPageIndex !== element.pageIndex;
    if (changedPage && previousPageIndex !== null) {
      if(hasContent)yield;
      if (isBlankWriter) {
        for (let p = previousPageIndex + 1; p <= element.pageIndex; p++) {
          blocks.push({ type: 'pageBreak', fromPageIndex: p - 1, toPageIndex: p });
        }
      } else {
        blocks.push({ type: 'pageBreak', fromPageIndex: previousPageIndex, toPageIndex: element.pageIndex });
      }
    } else if (hasContent && element.docxPageBreakBefore === true) {
      blocks.push({ type: 'pageBreak', fromPageIndex: element.pageIndex, toPageIndex: element.pageIndex });
    }
    previousPageIndex = element.pageIndex;
    blocks.push(...writerElementToPortableBlocks(element, diagnostics));
    hasContent = true;
  }
  if (isBlankWriter && previousPageIndex !== null) {
    for (let p = previousPageIndex + 1; p < preservedPageCount!; p++) {
      blocks.push({ type: 'pageBreak', fromPageIndex: p - 1, toPageIndex: p });
    }
    if (previousPageIndex + 1 < preservedPageCount!) blocks.push(lastEmptyPageAnchor());
  }

  return {
    blocks,
    diagnostics,
    exportedElementCount: visibleElements.length,
    skippedHiddenElementCount: elements.length - visibleElements.length,
    fatal: hasFatalDocxDiagnostics(diagnostics),
  };
}

/** Some DOCX viewers suppress a break at EOF. An editable whitespace-only
 * paragraph holds the final authored blank page without visible text. */
function lastEmptyPageAnchor(): PortableExportBlock {
  return { type: 'paragraph', children: [{ text: '\u00a0', style: {} }] };
}

function writerElementToPortableBlocks(
  element: WriterElementV2,
  diagnostics: WriterDocxExportDiagnostic[],
): PortableExportBlock[] {
  if (WRITER_TEXT_ELEMENT_TYPES.has(element.type)) {
    return richTextElementToPortableBlocks(element, diagnostics);
  }

  if (element.type === 'tableBox') {
    const result = tableDataToPortableBlock(element);
    diagnostics.push(...result.diagnostics);

    if (result.block) {
      return [result.block];
    }

    const retained=element.plainText?.trim();
    return [
      createFallbackParagraph('[Invalid table]',element),
      ...(retained&&retained!=='[Invalid table]'?[createFallbackParagraph(retained,element)]:[]),
    ];
  }

  if (element.type === 'imageBox') {
    const assetId = element.imageAssetId ?? element.assetIds?.[0];
    if (!assetId && !element.imageCaption?.trim()) {
      diagnostics.push(createWriterDocxDiagnostic(
        'warning', 'MISSING_IMAGE_ASSET', 'Image block has no asset reference for DOCX export.', element,
      ));
      return [createFallbackParagraph('[Missing image]', element)];
    }

    // A captioned figure stays grouped for the renderer, even if its asset
    // is absent. The renderer will emit a single warning and keep the caption.

    return [
      {
        type: 'image',
        elementId: element.id,
        elementType: element.type,
        pageIndex: element.pageIndex,
        assetId,
        altText: element.plainText || undefined,
        caption: element.imageCaption,
        width: element.rect.width,
        height: element.rect.height,
      },
    ];
  }

  diagnostics.push(
    createWriterDocxDiagnostic(
      'warning',
      'UNKNOWN_ELEMENT_TYPE',
      `Unsupported Writer element type "${element.type}" skipped.`,
      element,
    ),
  );

  return [];
}

function richTextElementToPortableBlocks(
  element: WriterElementV2,
  diagnostics: WriterDocxExportDiagnostic[],
): PortableExportBlock[] {
  const fallbackText = buildFallbackTextForTextElement(element);

  if (!element.editorStateJson && fallbackText) {
    diagnostics.push(
      createWriterDocxDiagnostic(
        'info',
        'PLAIN_TEXT_FALLBACK_USED',
        'Writer element had no editorStateJson; plainText/review fallback was used.',
        element,
      ),
    );
  }

  if (element.editorStateJson && !isValidJson(element.editorStateJson)) {
    diagnostics.push(
      createWriterDocxDiagnostic(
        'warning',
        'INVALID_EDITOR_STATE',
        'Writer element had malformed editorStateJson; plainText fallback was used.',
        element,
      ),
    );

    if (fallbackText) {
      diagnostics.push(
        createWriterDocxDiagnostic(
          'info',
          'PLAIN_TEXT_FALLBACK_USED',
          'Malformed editorStateJson fell back to plainText/review text.',
          element,
        ),
      );
    }
  }

  const pdfBlocks = editorStateToPdfBlocks(
    element.editorStateJson,
    fallbackText,
  );

  const portableBlocks = pdfBlocksToPortableBlocks(pdfBlocks, {
    elementId: element.id,
    elementType: element.type,
    pageIndex: element.pageIndex,
  });

  return portableBlocks.map((block) => {
    const styled=applyElementDefaultTextStyle(block, element);
    const source=element.sourceEquationText;
    // A persisted math reading is evidence, not an instruction to restore
    // stale text after an edit. Only a single unchanged paragraph qualifies.
    return portableBlocks.length===1&&styled.type==='paragraph'&&source&&
      styled.children.map(run=>run.text).join('')===source
      ? {...styled,equationText:source}:styled;
  });
}

function buildFallbackTextForTextElement(element: WriterElementV2): string {
  if (element.plainText) {
    return element.plainText;
  }

  if (element.review) {
    const parts = [
      `Review: ${element.review.status}`,
      `Priority: ${element.review.priority}`,
      `Category: ${element.review.category}`,
    ];

    if (element.review.author) {
      parts.push(`Author: ${element.review.author}`);
    }

    if (element.review.assignee) {
      parts.push(`Assignee: ${element.review.assignee}`);
    }

    return parts.join(' | ');
  }

  return '';
}

function createFallbackParagraph(
  text: string,
  element: WriterElementV2,
): PortableExportBlock {
  return {
    type: 'paragraph',
    elementId: element.id,
    elementType: element.type,
    pageIndex: element.pageIndex,
    children: [
      {
        text,
        style: {
          fontFamily: element.style.fontFamily,
          fontSize: element.style.fontSize,
          color: element.style.textColor,
        },
      },
    ],
  };
}

function applyElementDefaultTextStyle(
  block: PortableExportBlock,
  element: WriterElementV2,
): PortableExportBlock {
  if (block.type === 'paragraph' || block.type === 'heading') {
    return {
      ...block,
      children: block.children.map((child) => ({
        ...child,
        style: applyDefaultRunStyle(block.type === 'heading'
          ? { ...child.style, bold: child.style.explicitWeight ? child.style.bold : true, fontSize: child.style.fontSize ?? WRITER_HEADING_SIZE[block.tag] }
          : child.style, element),
      })),
    };
  }

  if (block.type === 'list') {
    return {
      ...block,
      items: block.items.map((item) => ({
        ...item,
        children: item.children.map((child) => ({
          ...child,
          style: applyDefaultRunStyle(child.style, element),
        })),
      })),
    };
  }

  if (block.type === 'table') {
    return {
      ...block,
      rows: block.rows.map((row) => ({
        ...row,
        cells: row.cells.map((cell) => ({
          ...cell,
          children: cell.children.map((child) =>
            applyElementDefaultTextStyle(child, element),
          ),
        })),
      })),
    };
  }

  return block;
}

function applyDefaultRunStyle(
  style: PortableTextStyle,
  element: WriterElementV2,
): PortableTextStyle {
  return {
    ...style,
    fontFamily: style.fontFamily ?? element.style.fontFamily,
    fontSize: style.fontSize ?? element.style.fontSize,
    color: style.color ?? element.style.textColor,
  };
}

function isValidJson(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}
