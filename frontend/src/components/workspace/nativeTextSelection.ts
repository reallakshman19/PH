import { listNativeTextRowItems } from '@/core/existing-text/nativeTextRows';
import { nativeTextSpanId } from '@/core/existing-text/nativeTextSourceCatalog';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { useEffect, useState } from 'react';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { readExistingTextPageContentStreamsFromDocument } from '@/adapters/pdf-text/PdfLibExistingTextContentStreams';
import { listNativeTextSourceItems } from '@/core/existing-text/nativeTextSourceCatalog';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { sourceTextLayoutBasis } from '@/core/existing-text/frameGeometry';
import { normalizeExistingTextForMatch } from '@/core/existing-text/fontDecoding';
import type { ExistingTextSpan, ExistingTextPageContext } from '@/core/existing-text/types';
import type { TextLayerItem } from '@/adapters/pdf-renderer/PdfRendererAdapter';

export interface NativeTextHitItem extends TextLayerItem {
  nativeSpan: ExistingTextSpan;
}

type Parsed = { lib: Awaited<ReturnType<typeof pdfLib>>; document: import('pdf-lib').PDFDocument; pages: Map<string, ExistingTextSpan[]> };
const documents = new WeakMap<Uint8Array, Promise<Parsed>>();

function parsedDocument(bytes: Uint8Array): Promise<Parsed> {
  const cached = documents.get(bytes);
  if (cached) return cached;
  const pending = pdfLib().then(async lib => ({
    lib, document: await lib.PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false }), pages: new Map<string, ExistingTextSpan[]>(),
  }));
  documents.set(bytes, pending);
  void pending.catch(() => { if (documents.get(bytes) === pending) documents.delete(bytes); });
  return pending;
}

export async function readNativeSelectionSpans(bytes: Uint8Array, context: ExistingTextPageContext) {
  const { lib, document, pages } = await parsedDocument(bytes);
  const key = JSON.stringify([context.revisionId, context.pageId, context.pageIndex]);
  const cached = pages.get(key);
  if (cached) return cached;
  const content = readExistingTextPageContentStreamsFromDocument(document, context.pageIndex, lib);
  const runs = listNativeTextSourceItems(content, context);
  const rows = listNativeTextRowItems(content, context).filter(item => item.nativeRow);
  const spans = [...runs, ...rows].map(item => buildExistingTextSpan(context, item));
  pages.set(key, spans);
  return spans;
}

/** Viewport geometry is only for pointer picking; ownership is the source locator. */
export function projectNativeTextHitItems(page: PDFPageProxy, scale: number, spans: readonly ExistingTextSpan[]): NativeTextHitItem[] {
  const viewport = page.getViewport({ scale });
  return spans.flatMap(span => {
    const basis = sourceTextLayoutBasis(span.transform);
    if (!basis) return [];
    const { origin, baseline, up, sourceFontSizePt } = basis;
    const width = span.advanceWidthPt;
    // Same em/descender envelope used by the ordinary PDF text layer.
    const corners = [0, width].flatMap(along => [-span.sourceHeightPt * 0.2, span.sourceHeightPt].map(across =>
      viewport.convertToViewportPoint(origin.x + along * baseline.x + across * up.x,
        origin.y + along * baseline.y + across * up.y)));
    const x = Math.min(...corners.map(p => p[0])), y = Math.min(...corners.map(p => p[1]));
    const w = Math.max(...corners.map(p => p[0])) - x, h = Math.max(...corners.map(p => p[1])) - y;
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return [];
    return [{ id: span.id, sourceIndex: span.sourceIndex, text: span.text, nativeSpan: span,
      x, y, width: w, height: h, fontSize: sourceFontSizePt * viewport.scale }];
  });
}

/** Last painted run wins for coincident source hit boxes. No text comparison. */
export function pickNativeTextHit(items: readonly NativeTextHitItem[], x: number, y: number, individualRun = false) {
  const hits = items.filter(item => x >= item.x && x <= item.x + item.width &&
    y >= item.y && y <= item.y + item.height);
  const runs = hits.filter(item => !item.nativeSpan.nativeRow);
  if (individualRun) return runs.at(-1);
  const run = runs.at(-1);
  return run ? hits.find(item => item.nativeSpan.nativeRow?.some(member =>
    nativeTextSpanId(member.source) === run.id)) ?? run : hits.at(-1);
}

/** Keep the default hit and layout surfaces free of duplicated member spans. */
export function primaryNativeSpans(spans: readonly ExistingTextSpan[]) {
  const grouped = new Set(spans.flatMap(span => span.nativeRow?.map(member => nativeTextSpanId(member.source)) ?? []));
  return spans.filter(span => !grouped.has(span.id));
}
export function primaryNativeHitItems(items: readonly NativeTextHitItem[], selectedId?: string) {
  const primary = new Set(primaryNativeSpans(items.map(item => item.nativeSpan)).map(span => span.id));
  return items.filter(item => primary.has(item.id) || item.id === selectedId);
}

export function useNativeTextHitItems(doc: PDFDocumentProxy, bytes: Uint8Array | null, revisionId: string,
  pageId: string | null, pageNumber: number, scale: number, enabled: boolean): readonly NativeTextHitItem[] {
  const [result, setResult] = useState<{ doc: PDFDocumentProxy; bytes: Uint8Array; revisionId: string;
    pageId: string; pageNumber: number; scale: number; items: NativeTextHitItem[] } | null>(null);
  useEffect(() => {
    if (!enabled || !bytes || !pageId || !revisionId) return;
    let active = true;
    void Promise.all([doc.getPage(pageNumber), readNativeSelectionSpans(bytes, { revisionId, pageId, pageIndex: pageNumber - 1 })])
      .then(([page, spans]) => {
        if (active) setResult({ doc, bytes, revisionId, pageId, pageNumber, scale,
          items: projectNativeTextHitItems(page, scale, spans) });
      }).catch(() => {
        // Existing displayed-text editing remains available for unreadable source programs.
        if (active) setResult(null);
      });
    return () => { active = false; };
  }, [doc, bytes, revisionId, pageId, pageNumber, scale, enabled]);
  return enabled && result && result.doc === doc && result.bytes === bytes &&
    result.revisionId === revisionId && result.pageId === pageId && result.pageNumber === pageNumber &&
    result.scale === scale ? result.items : [];
}

/** Presentation only: avoid listing a displayed duplicate of an already
 * source-owned run. This never assigns an operator to a displayed span.
 * Multi-show displayed rows remain available until the source-row migration. */
export function reconcileNativeInspectorSpans(
  displayed: readonly ExistingTextSpan[], native: readonly ExistingTextSpan[], selectedNativeId?: string,
): ExistingTextSpan[] {
  const included = new Set<string>();
  const result: ExistingTextSpan[] = [];
  const append = (span: ExistingTextSpan) => {
    if (!included.has(span.id)) { included.add(span.id); result.push(span); }
  };
  const byText = new Map<string, ExistingTextSpan[]>();
  for (const span of primaryNativeSpans(native)) {
    const key = normalizeExistingTextForMatch(span.text);
    const matches = byText.get(key);
    if (matches) matches.push(span);
    else byText.set(key, [span]);
  }
  for (const span of displayed) {
    // This is only dropdown de-duplication, not source matching for mutation.
    const samePresentation = (byText.get(normalizeExistingTextForMatch(span.text)) ?? []).filter(candidate =>
      candidate.transform.every((v, i) => Math.abs(v - span.transform[i]) <= 0.05));
    if (samePresentation.length) samePresentation.forEach(append);
    else append(span);
  }
  if (displayed.length === 0) primaryNativeSpans(native).forEach(append);
  const selected = native.find(span => span.id === selectedNativeId);
  if (selected) append(selected);
  return result;
}
