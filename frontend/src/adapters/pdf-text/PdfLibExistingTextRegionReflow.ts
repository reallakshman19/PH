import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { isExistingTextRegionConstraint } from '@/core/existing-text/commandValidation';
import { getExistingTextPageProgram } from '@/core/existing-text/existingTextPageProgram';
import { wrapMeasuredText } from '@/core/existing-text/paragraphReflowEngine';
import { resolveIndependentTextRow } from '@/core/existing-text/independentTextShow';
import { prepareExistingTextReflowClearance, type FontBox, type PageRect } from '@/core/existing-text/nativeTextClearance';
import type { ExistingTextContentStreamReadResult } from '@/core/existing-text/provenanceTypes';
import type { ExistingTextRegionConstraint, ExistingTextRegionPreview, ExistingTextSpan } from '@/core/existing-text/types';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { resolveBestMatchingStandard14Font, standardFontForBaseFont } from './PdfLibExistingTextFont';
import { extractAllPageFonts } from './PdfLibFontExtractor';
import { readVerifiedGlyphPaint } from './PdfLibExistingTextGlyphPaint';
import { readPaintResources } from './PdfLibExistingTextTrueType';

type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Doc = import('pdf-lib').PDFDocument;

export async function prepareExistingTextRegionReflow(
  document: Doc, lib: Lib, content: ExistingTextContentStreamReadResult,
  firstSpan: ExistingTextSpan, replacement: string, dimensions: ExistingTextRegionConstraint,
  signal?: AbortSignal,
) {
  throwIfAborted(signal, 'check the PDF reflow region');
  const fail = (message: string): never => { throw new Error(message); };
  if (!isExistingTextRegionConstraint(dimensions) || !replacement.trim() || replacement.length > 4000
    || !/^[\x20-\x7e\n]+$/.test(replacement) || !content.complete) {
    return fail('Enter printable text and a valid reflow width and height.');
  }
  const page = document.getPage(firstSpan.pageIndex);
  const unit = page.node.lookup(lib.PDFName.of('UserUnit'));
  if (unit !== undefined && (!(unit instanceof lib.PDFNumber) || unit.asNumber() !== 1)) {
    return fail('The page uses a unit scale this reflow tool does not support.');
  }
  const rows = [firstSpan, ...(dimensions.followingRows ?? [])];
  const program = getExistingTextPageProgram(content);
  if (!program) return fail('The original PDF text shows could not be verified.');
  const selected = rows.flatMap((span, i) => {
    // The source catalog owns physical text shows, but does not manufacture
    // PDF.js bidi metadata. For its printable ASCII runs the original positive
    // axis-aligned transform proves upright progression. Never infer direction
    // for arbitrary Unicode or an unbound displayed row.
    const [a,b,c,d] = span.transform;
    const sourceUprightAscii = span.direction === undefined &&
      !!(span.nativeSource || span.nativeRow) && /^[\x20-\x7e]+$/.test(span.text) &&
      [a,b,c,d].every(Number.isFinite) && a > 0 && d > 0 && b === 0 && c === 0;
    const leftToRight = span.direction === 'ltr' || sourceUprightAscii;
    if (span.pageId !== firstSpan.pageId || span.pageIndex !== firstSpan.pageIndex || span.revisionId !== firstSpan.revisionId
      || !leftToRight || span.editability !== 'native-replacement-candidate' || span.rotationDegrees !== 0
      || span.skewCosine !== 0 || span.fontName !== firstSpan.fontName || Math.abs(span.fontSizePt - firstSpan.fontSizePt) > 0.05
      || Math.abs(span.originPt.x - firstSpan.originPt.x) > 3
      || (i > 0 && (rows[i - 1].originPt.y - span.originPt.y <= 0
        || rows[i - 1].originPt.y - span.originPt.y > firstSpan.fontSizePt * 2.5))) {
      return fail('Choose one upright row or consecutive adjacent lines with the same font and left edge.');
    }
    const result = resolveIndependentTextRow(content, span);
    if ('reason' in result) return fail(result.reason);
    return result.fragments;
  });
  if (selected.length > 48) return fail('Select a smaller text region.');
  const targets = new Set(selected.map(f => f.show.placement.operationIndex));
  const stack: boolean[] = [];
  let inText = false;
  for (const [i, op] of program.operations.entries()) {
    if (op.operator === 'BT' || op.operator === 'ET') {
      if (inText === (op.operator === 'BT')) return fail('The PDF text blocks are not balanced.');
      inText = op.operator === 'BT';
    }
    if (op.operator === 'BDC' || op.operator === 'BMC') {
      const [tag, properties] = op.operands;
      stack.push(tag?.kind === 'name' && tag.name === 'Artifact'
        && (op.operator === 'BMC' ? op.operands.length === 1 : properties?.kind === 'dict'
          && Object.keys(properties.entries).every(key => ['Type', 'Subtype', 'Attached'].includes(key))));
    } else if (op.operator === 'EMC' && stack.pop() === undefined) {
      return fail('The marked PDF content is not balanced.');
    }
    if (targets.has(i) && (!inText || stack.some(value => !value))) return fail('Tagged text or alternate text needs a separate editing path.');
  }
  if (stack.length || inText) return fail('The marked PDF content or text blocks are not balanced.');

  const fonts = extractAllPageFonts(page, lib);
  const sourceFont = selected[0].show.provenance.fontResourceName;
  const sourceFonts = new Set(selected.map(f => f.show.provenance.fontResourceName));
  if (sourceFonts.size !== 1) return fail('Choose text with a single source font.');
  const metadata = fonts.get(sourceFont);
  if (!metadata) return fail('The source font is unavailable.');
  const fontName = standardFontForBaseFont(resolveBestMatchingStandard14Font(metadata, sourceFont), lib);
  const embedder = lib.StandardFontEmbedder.for(fontName as unknown as Parameters<typeof lib.StandardFontEmbedder.for>[0]);
  const fontBox = embedder.font.FontBBox as FontBox;
  const sourceBox = metadata.descriptor?.fontBBox ?? (metadata.baseFont === fontName ? fontBox : undefined);
  if (!sourceBox) return fail('The original font has no verified glyph bounds.');
  const size = firstSpan.fontSizePt;
  if (!Number.isFinite(size) || size < 5 || size > 100) return fail('The source font size is outside the supported range.');
  const leftAllowance = Math.max(0, -sourceBox[0], -fontBox[0]) * size / 1000 + 1;
  const ascent = Math.max(sourceBox[3], fontBox[3]) * size / 1000 + 1;
  const descent = Math.max(-fontBox[1], 0) * size / 1000 + 1;
  const leading = Math.max(size * 1.22, (fontBox[3] - fontBox[1]) * size / 1000 + 1);
  const { widthPt } = dimensions;
  let heightPt = dimensions.heightPt;
  const warnings: string[] = [];
  const region = { left: firstSpan.originPt.x - leftAllowance, top: firstSpan.originPt.y + ascent,
    right: firstSpan.originPt.x - leftAllowance + widthPt, bottom: firstSpan.originPt.y + ascent - heightPt };

  const width = (text: string) => Array.from(text).reduce((total, ch) => total + embedder.widthOfTextAtSize(ch, size), 0);
  const rightAllowance = Math.max(0, fontBox[2]) * size / 1000 + 1;
  const limit = widthPt - leftAllowance - rightAllowance;
  const lines: ExistingTextRegionPreview['lines'] = [];
  for (const text of wrapMeasuredText(replacement, Math.max(1, limit), width)) {
    lines.push({ text, leftPt: leftAllowance, baselineFromTopPt: ascent + lines.length * leading });
  }
  const grow = (required: number) => {
    if (required > heightPt) {
      heightPt = required;
      region.bottom = region.top - heightPt;
      if (!warnings.includes('Text region height expanded to retain all content.')) warnings.push('Text region height expanded to retain all content.');
    }
  };
  grow((lines.at(-1)?.baselineFromTopPt ?? ascent) + descent);

  const fontBoxes = new Map<string, FontBox>();
  for (const [name, meta] of fonts) {
    if (meta.descriptor?.fontBBox) fontBoxes.set(name, meta.descriptor.fontBBox);
    else {
      const mapped = standardFontForBaseFont(resolveBestMatchingStandard14Font(meta, name), lib);
      if (meta.baseFont === mapped) fontBoxes.set(name, lib.StandardFontEmbedder.for(
        mapped as unknown as Parameters<typeof lib.StandardFontEmbedder.for>[0]).font.FontBBox as FontBox);
    }
  }
  const media = page.getMediaBox(); const crop = page.getCropBox();
  const pageBox = { left: Math.max(media.x, crop.x), bottom: Math.max(media.y, crop.y),
    right: Math.min(media.x + media.width, crop.x + crop.width), top: Math.min(media.y + media.height, crop.y + crop.height) };
  const annotations: PageRect[] = [];
  for (const entry of page.node.Annots()?.asArray() ?? []) {
    const annotation = document.context.lookup(entry);
    const rect = annotation instanceof lib.PDFDict ? annotation.lookup(lib.PDFName.of('Rect')) : undefined;
    if (!(rect instanceof lib.PDFArray) || rect.size() !== 4 || !rect.asArray().every((_, i) => rect.lookup(i) instanceof lib.PDFNumber)) {
      return fail('An annotation on this page has no verified rectangle.');
    }
    const [x1, y1, x2, y2] = rect.asArray().map((_, i) => rect.lookup(i, lib.PDFNumber).asNumber());
    if (![x1, y1, x2, y2].every(Number.isFinite)) return fail('An annotation rectangle is invalid.');
    annotations.push({ left: Math.min(x1, x2), bottom: Math.min(y1, y2), right: Math.max(x1, x2), top: Math.max(y1, y2) });
  }
  const preciseGlyphInk = await readVerifiedGlyphPaint(page, lib, content, signal);
  const clearance = prepareExistingTextReflowClearance({ content, sources: selected.map(f => f.show), region, pageBox,
    annotations, fontBoxes, preciseGlyphInk, resources: readPaintResources(page, lib) });
  if ('issue' in clearance) warnings.push(clearance.issue);

  // Keep the first baseline anchored. For later lines, reserve the nearest
  // safe baseline below the previous line and any crossed obstacle. Each jump
  // is to a verified obstacle boundary, not a pixel-by-pixel trial or a
  // change to the protected content. The box and original font size stay fixed.
  let previousBaseline = 0;
  let spacedAroundPaint = false;
  for (const [index, line] of lines.entries()) {
    const intended = index === 0 ? ascent : previousBaseline + leading;
    line.baselineFromTopPt = intended;
    if (line.text && !('issue' in clearance)) {
      const x = region.left + line.leftPt;
      const beforeLast = width(line.text.slice(0, -1));
      const lineTop = fontBox[3] * size / 1000;
      for (let steps = 0; ; steps++) {
        throwIfAborted(signal, 'place the next clear PDF text line');
        const y = region.top - line.baselineFromTopPt;
        grow(line.baselineFromTopPt + descent);
        const blocked = clearance.checkLine({
          left: x + Math.min(0, fontBox[0]) * size / 1000, bottom: y + fontBox[1] * size / 1000,
          right: x + beforeLast + fontBox[2] * size / 1000, top: y + lineTop,
        });
        if (!blocked) break;
        if (index === 0 || blocked.blockingBottom === undefined || steps >= 31) { warnings.push(blocked.issue); break; }
        line.baselineFromTopPt = Math.max(line.baselineFromTopPt + 0.25, region.top - blocked.blockingBottom + lineTop + 0.25);
        spacedAroundPaint = true;
      }
    }
    previousBaseline = line.baselineFromTopPt;
  }
  grow((lines.at(-1)?.baselineFromTopPt ?? ascent) + descent);
  if (region.bottom < pageBox.bottom || region.right > pageBox.right) warnings.push('Text extends beyond the visible page; adjust the region if needed.');
  const first = selected[0];
  return { page, region, selected, first, embedder, preview: { widthPt, heightPt, font: fontName, fontSizePt: size, lines, warnings: [...new Set(warnings)], ...(spacedAroundPaint ? { spacedAroundPaint: true as const } : {}) } };
}
