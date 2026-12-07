import { refreshGeneratedPdfContentStreams } from '@/core/pdf/refreshGeneratedPdfContentStreams';
import { duplicateCheckpointObjectsPerTick } from '@/core/pdf/pdfMutationSaveCadence';
import { planExistingFormTextEdit } from '@/adapters/pdf-text/PdfLibExistingTextForms';
import {
  isOperationCancelledError,
  raceWithAbort,
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import {PdfEditAdapter} from '@/adapters/pdf-edit/PdfEditAdapter';
import {captureIncrementalPdfBaseline,serializeIncrementalPdfUpdate,type IncrementalPdfBaseline} from '@/core/pdf/incrementalPdfUpdate';
import {rebindCopiedPageAnnotationOwners} from '@/core/pdf-annotations/rebindCopiedPageAnnotationOwners';
import {capturePageLabels,restorePageLabels,hasPageWidgets,reconcileLocalPageDestinations,transferCopiedPageLabels,transferCopiedPageLinks,transferCopiedOutlines} from './nativePageDependencies';
import {adoptCopiedFormWidgets,removePageFormWidgets} from './nativeFormDependencies';
import { applyPdfLibPageLabels } from './pdfLibPageLabels';
import { applyPdfLibHeaderFooterPlan } from './pdfLibHeaderFooter';
import {
  applySimpleExistingTextReplacementToDocument,
} from '@/adapters/pdf-text/PdfLibExistingTextReplacement';
import {
  applyReconstructedExistingTextReplacementToDocument,
} from '@/adapters/pdf-text/PdfLibExistingTextReconstruction';
import {
  applyExistingTextParagraphReplacementToDocument,
} from '@/adapters/pdf-text/PdfLibExistingTextParagraphReconstruction';
import {
  applyExistingTextTableCellReplacementToDocument,
} from '@/adapters/pdf-text/PdfLibExistingTextTableCellReconstruction';
import {
  eraseExistingTextSpanFromDocument,
} from '@/adapters/pdf-text/PdfLibExistingTextErasure';
import {
  applyMultiColumnParagraphReplacementToDocument,
} from '@/adapters/pdf-text/PdfLibMultiColumnReconstruction';
import {
  reconcileOcrTextInDocument,
} from '@/adapters/pdf-text/PdfLibOcrVectorReconciliation';
import {
  applyCrossPageFlowToDocument,
} from '@/adapters/pdf-text/PdfLibCrossPageFlowReconstruction';
import {
  applyMoveTextFrameToDocument,
  applyResizeTextFrameToDocument,
} from '@/adapters/pdf-text/PdfLibExistingTextFrameReconstruction';
import { findParagraphForSpan } from '@/core/existing-text/paragraphClusterer';
import { resolveIndependentTextShow } from '@/core/existing-text/independentTextShow';
import { createExistingTextEditIntent } from '@/core/existing-text/model';
import { readExistingTextPageContentStreamsFromDocument } from '@/adapters/pdf-text/PdfLibExistingTextContentStreams';
import type {
  PdfMutationCommitResult,
  PdfMutationEngine,
  PdfMutationEngineOpenInput,
  PdfMutationPageMetrics,
  PdfMutationPageLabelEntry,
  PdfMutationTextDrawOperation,
  PdfMutationVisualMaskOperation,
  PdfMutationHeaderFooterPage,
  PdfMutationHeaderFooterResult,
  PdfMutationSession,
} from '@/core/pdf-mutation/types';

import { applyPdfResizeAtOriginalScale, type NativeResizeOptions } from '@/core/pdf-mutation/pdfNativePageResize';
import { applyPdfCrop, type CropMarginOptions } from '@/core/pdf-mutation/pdfMarginCropping';

type PdfLibDocument = import('pdf-lib').PDFDocument;
type PdfLibNamespace = Awaited<ReturnType<typeof pdfLib>>;

type SessionState = 'open' | 'committed' | 'disposed';

export class PdfLibMutationSession implements PdfMutationSession {
  private state: SessionState = 'open';
  private preserveFieldAppearances = false;
  private nextIncrementalBaseline?:IncrementalPdfBaseline;
  private readonly dependencyWarnings:string[]=[];
  private readonly donorDocuments=new Map<Uint8Array,PdfLibDocument>();
  takeDependencyWarnings(){return this.dependencyWarnings.splice(0);}
  private document: PdfLibDocument;
  private readonly lib: PdfLibNamespace;
  private signal?: AbortSignal;
  setOperationSignal(signal?:AbortSignal){this.signal=signal;this.assertOpen('begin retained PDF operation');}
  private readonly retained?:{publish:(bytes:Uint8Array,document:PdfLibDocument,preserveFieldAppearances:boolean)=>void};

  constructor(
    document: PdfLibDocument,
    lib: PdfLibNamespace,
    signal?: AbortSignal,
    retained?: {preserveFieldAppearances:boolean;publish:(bytes:Uint8Array,document:PdfLibDocument,preserveFieldAppearances:boolean)=>void},
  ) {
    this.document = document;
    this.lib = lib;
    this.signal = signal;
    this.retained=retained;
    if(retained)this.preserveFieldAppearances=retained.preserveFieldAppearances;
  }

  get pageCount(): number {
    this.assertOpen('read page count');
    return this.document.getPageCount();
  }

  getPageMetrics(pageIndex: number): PdfMutationPageMetrics {
    this.assertOpen('read page metrics');
    this.assertPageIndex(pageIndex);
    const page = this.document.getPage(pageIndex);
    const crop = page.getCropBox();
    const rotation = normalizeDegrees(page.getRotation().angle);
    const sideways = rotation === 90 || rotation === 270;

    return {
      width: page.getWidth(),
      height: page.getHeight(),
      rotation,
      displayWidth: sideways ? crop.height : crop.width,
      displayHeight: sideways ? crop.width : crop.height,
    };
  }

  resizePagesAtOriginalScale(options: NativeResizeOptions) {
    this.assertOpen('resize pages at original scale');
    const changes = applyPdfResizeAtOriginalScale(this.document, this.lib, { ...options, signal: this.signal });
    if (changes.length) this.preserveFieldAppearances = true;
    return changes;
  }

  cropPages(options: CropMarginOptions) {
    this.assertOpen('crop pages');
    const changes = applyPdfCrop(this.document, this.lib, { ...options, signal: this.signal });
    if (changes.length) this.preserveFieldAppearances = true;
    return changes;
  }

  async readWorkflowRotationBases(indices:readonly number[],angle:90|180|270){
    const {readPdfFlowPageBasis}=await import('@/core/writer-v2/export/pdfFlowPageBasis');
    return Promise.all([...new Set(indices)].map(async pageIndex=>{this.assertPageIndex(pageIndex);const basis=await readPdfFlowPageBasis(this.document.getPage(pageIndex));return {pageIndex,angle,width:basis.width,height:basis.height};}));
  }

  rotatePages(
    pageIndices: readonly number[],
    deltaDegrees: 90 | 180 | 270,
  ): void {
    this.assertOpen('rotate pages');

    const selected = Array.from(new Set(pageIndices)).sort(
      (left, right) => left - right,
    );

    for (const pageIndex of selected) {
      this.assertPageIndex(pageIndex);
      throwIfAborted(this.signal, 'rotate pages');

      const page = this.document.getPage(pageIndex);
      const nextRotation = normalizeDegrees(
        page.getRotation().angle + deltaDegrees,
      );
      page.setRotation(this.lib.degrees(nextRotation));
    }
  }


  async reorderPages(
    order: readonly number[],
  ): Promise<void> {
    this.assertOpen('reorder pages');
    const pageCount = this.document.getPageCount();

    if (order.length !== pageCount) {
      throw new Error(
        'Reorder list length does not match page count',
      );
    }

    const sorted = [...order].sort((left, right) => left - right);
    for (let index = 0; index < pageCount; index += 1) {
      throwIfAborted(this.signal, 'reorder pages');
      if (sorted[index] !== index) {
        throw new Error(
          'Reorder list is not a valid page permutation',
        );
      }
    }

    if (order.every((sourceIndex, index) => sourceIndex === index)) return;

    // This is a permutation, not an import. Retain the original document
    // context and page leaves so /Annots, /P, reply/popup links and catalog
    // destinations still point to the same native objects after the move.
    const labels=capturePageLabels(this.document,this.lib);
    const pages = this.document.getPages().slice();
    for (const page of pages) {
      throwIfAborted(this.signal, 'reorder pages: resolve inherited page settings');
      // Reinsertion may move a page out of its original /Pages branch.
      for (const key of this.lib.PDFPageLeaf.InheritableEntries) {
        const name = this.lib.PDFName.of(key);
        const inherited = page.node.getInheritableAttribute(name);
        if (!page.node.has(name) && inherited !== undefined) page.node.set(name, inherited);
      }
    }
    for (let i = pageCount - 1; i >= 0; i -= 1) {
      throwIfAborted(this.signal, 'reorder pages: detach page');
      this.document.removePage(i);
    }
    for (const index of order) {
      throwIfAborted(this.signal, 'reorder pages: reinsert page');
      this.document.addPage(pages[index]!);
    }
    restorePageLabels(this.document,this.lib,labels);
  }

  async removePages(
    pageIndices: readonly number[],
  ): Promise<void> {
    this.assertOpen('remove pages');
    const ordered = normalizePageIndices(pageIndices);
    const originalCount = this.document.getPageCount();
    if (ordered.some((index) => index >= originalCount)) {
      throw new Error('Cannot remove page outside the document');
    }
    if (ordered.length >= originalCount) {
      throw new Error('Cannot remove all pages from the document');
    }

    const labels=capturePageLabels(this.document,this.lib);
    const pages=this.document.getPages();
    for(const index of ordered){const page=pages[index];if(!page)continue;const affected=reconcileLocalPageDestinations(this.document,this.lib,page.ref);if(affected)this.dependencyWarnings.push(affected+' local destination(s) reference removed pages; not redirected to unrelated pages.');}
    const removedPages=ordered.map(index=>pages[index]!);
    if(removedPages.some(page=>hasPageWidgets(page,this.lib))){removePageFormWidgets(this.document,removedPages,this.lib);this.preserveFieldAppearances=true;}
    // Rebuilding into PDFDocument.create() copies *only* selected pages and
    // discards the original catalog, including unrelated native metadata.
    // pdf-lib's in-place removePage preserves the catalog and all surviving
    // page objects; delete backwards to avoid index shifts.
    for (let position = ordered.length - 1; position >= 0; position -= 1) {
      throwIfAborted(this.signal, 'remove pages');
      this.document.removePage(ordered[position]!);
    }
    // pdf-lib 1.17.1 removePage updates the catalog and pageCount, but
    // does not invalidate its page cache. Retained sessions subsequently
    // resolving by index would otherwise mutate the deleted page.
    (this.document as unknown as { pageCache: { invalidate(): void } }).pageCache.invalidate();
    restorePageLabels(this.document,this.lib,labels);
  }

  insertBlankPage(
    atIndex: number,
    size: { width: number; height: number },
  ): void {
    this.assertOpen('insert blank page');
    throwIfAborted(this.signal, 'insert blank page');

    const targetIndex = Math.max(
      0,
      Math.min(atIndex, this.document.getPageCount()),
    );
    const labels=capturePageLabels(this.document,this.lib);
    this.document.insertPage(targetIndex,[size.width,size.height]);
    restorePageLabels(this.document,this.lib,labels);
  }

  async duplicatePages(
    pageIndices: readonly number[],
  ): Promise<void> {
    this.assertOpen('duplicate pages');
    const selected = new Set(
      normalizePageIndices(pageIndices),
    );
    // Keep original page leaves and the catalog. Copy each selected page in
    // its own copier invocation so independent copies never share /Annots.
    const labels=capturePageLabels(this.document,this.lib);
    const count=this.document.getPageCount();
    for(const index of selected)this.assertPageIndex(index);
    for(let index=count-1;index>=0;index--){
      if(!selected.has(index))continue;
      throwIfAborted(this.signal,'duplicate page');
      const [copy]=await raceWithAbort(this.document.copyPages(this.document,[index]),this.signal,'duplicate page: copy');
      const original=this.document.getPage(index);
      this.document.insertPage(index+1,copy);
      rebindCopiedPageAnnotationOwners(copy,this.lib);
      this.dependencyWarnings.push(...transferCopiedPageLinks(this.document,this.document,[original],[copy],this.lib));
      const label=labels?.get(original.ref.toString());if(label)labels?.set(copy.ref.toString(),label);
      if(hasPageWidgets(copy,this.lib)){this.dependencyWarnings.push(...adoptCopiedFormWidgets(this.document,[copy],this.lib,this.document,[original]));this.preserveFieldAppearances=true;}
    }
    restorePageLabels(this.document,this.lib,labels);
  }

  private async rebuildFromOrder(
    order: readonly number[],
    operation: string,
  ): Promise<PdfLibDocument> {
    throwIfAborted(this.signal, operation);

    const output = await raceWithAbort(
      this.lib.PDFDocument.create(),
      this.signal,
      `${operation}: create output`,
    );
    const copied = await raceWithAbort(
      output.copyPages(this.document, [...order]),
      this.signal,
      `${operation}: copy pages`,
    );

    for (const page of copied) {
      throwIfAborted(this.signal, `${operation}: add page`);
      output.addPage(page);
    }

    return output;
  }


  async insertPdf(
    atIndex: number,
    donorBytes: Uint8Array,
    donorPageIndices?: readonly number[],
  ): Promise<void> {
    this.assertOpen('insert donor PDF');
    const donor = await this.loadDonor(
      donorBytes,
      'insert donor PDF',
    );
    const indicesToCopy = donorPageIndices && donorPageIndices.length > 0
      ? donorPageIndices.slice()
      : donor.getPageIndices();

    for (const pageIndex of indicesToCopy) {
      if (
        !Number.isInteger(pageIndex)
        || pageIndex < 0
        || pageIndex >= donor.getPageCount()
      ) {
        throw new Error(
          `Donor page index ${pageIndex} is outside 0..${Math.max(
            0,
            donor.getPageCount() - 1,
          )}.`,
        );
      }
    }

    let labels=capturePageLabels(this.document,this.lib);
    const sourcePages=indicesToCopy.map(index=>donor.getPage(index));
    const sourceLabels=capturePageLabels(donor,this.lib);
    const copied = await raceWithAbort(
      this.document.copyPages(
        donor,
        indicesToCopy,
      ),
      this.signal,
      'insert donor PDF: copy pages',
    );

    let targetIndex = Math.max(
      0,
      Math.min(atIndex, this.document.getPageCount()),
    );
    for (const page of copied) {
      throwIfAborted(
        this.signal,
        'insert donor PDF: insert page',
      );
      this.document.insertPage(targetIndex, page);
      rebindCopiedPageAnnotationOwners(page,this.lib);

      targetIndex += 1;
    }
    this.dependencyWarnings.push(...transferCopiedPageLinks(donor,this.document,sourcePages,copied,this.lib));
      this.dependencyWarnings.push(...transferCopiedOutlines(donor,this.document,sourcePages,copied,this.lib));
    labels=transferCopiedPageLabels(labels,sourceLabels,sourcePages,copied);
    if(copied.some(page=>hasPageWidgets(page,this.lib))){this.dependencyWarnings.push(...adoptCopiedFormWidgets(this.document,copied,this.lib,donor,sourcePages));this.preserveFieldAppearances=true;}
    restorePageLabels(this.document,this.lib,labels);
  }

  async replacePage(
    targetIndex: number,
    donorBytes: Uint8Array,
    donorPageIndex: number,
  ): Promise<void> {
    this.assertOpen('replace page from donor PDF');
    this.assertPageIndex(targetIndex);

    const donor = await this.loadDonor(
      donorBytes,
      'replace page from donor PDF',
    );
    if (
      !Number.isInteger(donorPageIndex)
      || donorPageIndex < 0
      || donorPageIndex >= donor.getPageCount()
    ) {
      throw new Error(
        `Donor page index ${donorPageIndex} is outside 0..${Math.max(
          0,
          donor.getPageCount() - 1,
        )}.`,
      );
    }

    const labels=capturePageLabels(this.document,this.lib);
    const prior=this.document.getPage(targetIndex);
    const [replacement]=await raceWithAbort(this.document.copyPages(donor,[donorPageIndex]),this.signal,'replace page: copy donor');
    throwIfAborted(this.signal,'replace page');
    this.document.insertPage(targetIndex,replacement);
    rebindCopiedPageAnnotationOwners(replacement,this.lib);
    this.dependencyWarnings.push(...transferCopiedPageLinks(donor,this.document,[donor.getPage(donorPageIndex)],[replacement],this.lib));
    reconcileLocalPageDestinations(this.document,this.lib,prior.ref,replacement.ref);
    const label=labels?.get(prior.ref.toString());if(label)labels?.set(replacement.ref.toString(),label);
    if(hasPageWidgets(prior,this.lib)){removePageFormWidgets(this.document,[prior],this.lib);this.preserveFieldAppearances=true;}
    if(hasPageWidgets(replacement,this.lib)){this.dependencyWarnings.push(...adoptCopiedFormWidgets(this.document,[replacement],this.lib,donor,[donor.getPage(donorPageIndex)]));this.preserveFieldAppearances=true;}
    this.document.removePage(targetIndex+1);
    (this.document as unknown as { pageCache: { invalidate(): void } }).pageCache.invalidate();
    restorePageLabels(this.document,this.lib,labels);
  }

  async appendPdfs(
    donorBytes: readonly Uint8Array[],
  ): Promise<void> {
    this.assertOpen('append donor PDFs');

    for (const [index, bytes] of donorBytes.entries()) {
      throwIfAborted(
        this.signal,
        `append donor PDF ${index}`,
      );
      const donor = await this.loadDonor(
        bytes,
        `append donor PDF ${index}`,
      );
      let labels=capturePageLabels(this.document,this.lib);
      const sourcePages=donor.getPages(),sourceLabels=capturePageLabels(donor,this.lib);
      const copied = await raceWithAbort(
        this.document.copyPages(
          donor,
          donor.getPageIndices(),
        ),
        this.signal,
        `append donor PDF ${index}: copy pages`,
      );
      for (const page of copied) {
        throwIfAborted(
          this.signal,
          `append donor PDF ${index}: add page`,
        );
        this.document.addPage(page);
        rebindCopiedPageAnnotationOwners(page,this.lib);
      }
      this.dependencyWarnings.push(...transferCopiedPageLinks(donor,this.document,sourcePages,copied,this.lib));
      this.dependencyWarnings.push(...transferCopiedOutlines(donor,this.document,sourcePages,copied,this.lib));
      labels=transferCopiedPageLabels(labels,sourceLabels,sourcePages,copied);
      restorePageLabels(this.document,this.lib,labels);
      if(copied.some(page=>hasPageWidgets(page,this.lib))){this.dependencyWarnings.push(...adoptCopiedFormWidgets(this.document,copied,this.lib,donor,sourcePages));this.preserveFieldAppearances=true;}
    }
  }

  private async loadDonor(
    bytes: Uint8Array,
    operation: string,
  ): Promise<PdfLibDocument> {
    throwIfAborted(this.signal, operation);
    const cached=this.donorDocuments.get(bytes);
    if(cached){this.donorDocuments.delete(bytes);this.donorDocuments.set(bytes,cached);return cached;}
    const donor=await raceWithAbort(this.lib.PDFDocument.load(bytes),this.signal,`${operation}: load donor`);
    if(bytes.byteLength<=32*1024*1024){
      while(this.donorDocuments.size>=4||[...this.donorDocuments.keys()].reduce((sum,item)=>sum+item.byteLength,0)+bytes.byteLength>32*1024*1024){const oldest=this.donorDocuments.keys().next().value;if(!oldest)break;this.donorDocuments.delete(oldest);}
      this.donorDocuments.set(bytes,donor);
    }
    return donor;
  }


  setPageLabels(
    entries: readonly PdfMutationPageLabelEntry[],
  ): void {
    this.assertOpen('set PDF PageLabels');
    throwIfAborted(this.signal, 'set PDF PageLabels');
    applyPdfLibPageLabels(
      this.document,
      this.lib,
      entries,
    );
  }


  async drawText(
    operations: readonly PdfMutationTextDrawOperation[],
  ): Promise<void> {
    this.assertOpen('draw text');
    if (operations.length === 0) return;

    const font = await raceWithAbort(
      this.document.embedFont(
        this.lib.StandardFonts.Helvetica,
      ),
      this.signal,
      'draw text: embed font',
    );

    for (const operation of operations) {
      this.assertPageIndex(operation.pageIndex);
      throwIfAborted(this.signal, 'draw text');

      const page = this.document.getPage(
        operation.pageIndex,
      );
      const textWidth = font.widthOfTextAtSize(
        operation.text,
        operation.fontSizePt,
      );
      const x =
        operation.align === 'left'
          ? operation.xPt
          : operation.align === 'center'
            ? (page.getWidth() - textWidth) / 2
            : page.getWidth()
              - operation.xPt
              - textWidth;

      page.drawText(operation.text, {
        x,
        y: operation.yPt,
        font,
        size: operation.fontSizePt,
        color: pdfLibColorFromHex(
          operation.color,
          this.lib,
        ),
        opacity: operation.opacity,
        rotate:
          operation.rotationDegrees !== undefined
            ? this.lib.degrees(
                operation.rotationDegrees,
              )
            : undefined,
      });
    }
  }

  drawVisualMasks(
    operations: readonly PdfMutationVisualMaskOperation[],
  ): void {
    this.assertOpen('draw visual masks');

    for (const operation of operations) {
      this.assertPageIndex(operation.pageIndex);
      throwIfAborted(this.signal, 'draw visual masks');

      const page = this.document.getPage(
        operation.pageIndex,
      );
      const drawY =
        page.getHeight()
        - operation.yFromTopPt
        - operation.heightPt;

      page.drawRectangle({
        x: operation.xPt,
        y: drawY,
        width: operation.widthPt,
        height: operation.heightPt,
        color: pdfLibColorFromHex(
          operation.fillColor,
          this.lib,
        ),
        opacity: 1,
      });
    }
  }


  async applyHeaderFooter(
    pages: readonly PdfMutationHeaderFooterPage[],
    binaryResources: Readonly<Record<string, Uint8Array>>,
  ): Promise<PdfMutationHeaderFooterResult> {
    this.assertOpen('apply header/footer');
    return applyPdfLibHeaderFooterPlan(
      this.document,
      this.lib,
      pages,
      binaryResources,
      this.signal,
    );
  }

  async replaceExistingText(
    input: Parameters<
      PdfMutationSession['replaceExistingText']
    >[0],
  ): ReturnType<
    PdfMutationSession['replaceExistingText']
  > {
    this.assertOpen(
      'replace existing PDF text',
    );
    return applySimpleExistingTextReplacementToDocument(
      this.document,
      this.lib,
      {
        ...input,
        signal: this.signal,
      },
    );
  }

  async reconstructExistingText(
    input: Parameters<
      PdfMutationSession['reconstructExistingText']
    >[0],
  ): ReturnType<
    PdfMutationSession['reconstructExistingText']
  > {
    this.assertOpen(
      'reconstruct existing PDF text',
    );
    return applyReconstructedExistingTextReplacementToDocument(
      this.document,
      this.lib,
      {
        ...input,
        signal: this.signal,
      },
    );
  }

  async replaceExistingParagraph(
    input: Parameters<
      PdfMutationSession['replaceExistingParagraph']
    >[0],
  ): ReturnType<
    PdfMutationSession['replaceExistingParagraph']
  > {
    this.assertOpen(
      'replace existing PDF paragraph',
    );
    return applyExistingTextParagraphReplacementToDocument(
      this.document,
      this.lib,
      {
        ...input,
        signal: this.signal,
      },
    );
  }

  async batchReplaceExistingText(
    input: Parameters<
      PdfMutationSession['batchReplaceExistingText']
    >[0],
  ): ReturnType<
    PdfMutationSession['batchReplaceExistingText']
  > {
    this.assertOpen('batch replace existing PDF text');
    const affected = new Set<number>();
    const failures: import('@/core/existing-text/batchFindReplaceTypes').BatchTextReplaceFailure[] = [];
    let replacedCount = 0;
    for (const item of input.items) {
      throwIfAborted(this.signal, 'batch replace existing PDF text');
      this.assertPageIndex(item.pageIndex);
      try {
        if (item.span.revisionId !== input.currentRevisionId || item.span.pageId !== item.pageId || item.span.pageIndex !== item.pageIndex) throw new Error('Search result belongs to a different page or revision.');
        // Re-read offsets after earlier edits; never fabricate provenance.
        const content = readExistingTextPageContentStreamsFromDocument(this.document, item.pageIndex, this.lib, this.signal);
        const formIntent = createExistingTextEditIntent(item.span, item.replacementText);
        const form = planExistingFormTextEdit(this.document, this.lib, content, item.span, formIntent, this.signal);
        if (form.kind === 'unsafe') throw new Error(form.reason);
        if (form.kind === 'editable') {
          await applySimpleExistingTextReplacementToDocument(this.document, this.lib, {
            currentRevisionId: input.currentRevisionId, span: item.span, intent: { ...formIntent, nativeFontEdit: true },
            provenance: form.plan.provenance, signal: this.signal,
          });
          affected.add(item.pageIndex);
          replacedCount++;
          continue;
        }
        const source = resolveIndependentTextShow(content, item.span);
        let done = false;
        if ('show' in source) {
          const intent = createExistingTextEditIntent(item.span, item.replacementText);
          // Same-font first, then the same source-aware font recovery as Apply.
          // Both attempts prepare all stream patches before committing them.
          for (const nativeFontEdit of [undefined, true] as const) {
            try {
              await applySimpleExistingTextReplacementToDocument(this.document, this.lib, {
                currentRevisionId: input.currentRevisionId, span: item.span, intent: { ...intent, nativeFontEdit },
                provenance: source.show.provenance, signal: this.signal,
              });
              done = true;
              break;
            } catch (error) {
              if (isOperationCancelledError(error)) throw error;
            }
          }
        }
        if (!done) {
          if (item.span.direction === 'ttb' || Math.abs(item.span.rotationDegrees) > 0.5 || item.span.skewCosine > 0.01) {
            throw new Error('This transformed source needs a native edit or an editable correction.');
          }
          const paragraph = findParagraphForSpan(item.span, [item.span]);
          await applyExistingTextParagraphReplacementToDocument(this.document, this.lib, {
            currentRevisionId: input.currentRevisionId, paragraph,
            intent: { schemaVersion: 1, paragraphId: paragraph.paragraphId, pageIndex: item.pageIndex,
              originalText: paragraph.fullText, replacementText: item.replacementText,
              reflowOptions: { columnWidthPt: Math.max(item.span.advanceWidthPt, item.replacementText.length*item.span.fontSizePt*0.6) } },
            signal: this.signal,
          });
        }
        affected.add(item.pageIndex); replacedCount++;
      } catch (error) {
        if (isOperationCancelledError(error)) throw error;
        failures.push({ pageIndex: item.pageIndex, spanId: item.span.id, sourceText: item.span.text, replacementText: item.replacementText,
          reason: error instanceof Error ? error.message : String(error) });
      }
    }
    return { replacedCount, affectedPageIndices: [...affected].sort((a,b) => a-b), failures };
  }

  async editTableCellText(
    input: Parameters<
      PdfMutationSession['editTableCellText']
    >[0],
  ): ReturnType<
    PdfMutationSession['editTableCellText']
  > {
    this.assertOpen('edit table cell existing PDF text');
    throwIfAborted(this.signal, 'edit table cell existing PDF text');
    this.assertPageIndex(input.span.pageIndex);

    return applyExistingTextTableCellReplacementToDocument(
      this.document,
      this.lib,
      {
        cell: input.cell,
        span: input.span,
        replacementText: input.replacementText,
        alignment: input.alignment,
        horizontalScalingPercent: input.horizontalScalingPercent,
        styleOverride: input.styleOverride,
        signal: this.signal,
      },
    );
  }

  async deleteExistingText(
    input: Parameters<PdfMutationSession['deleteExistingText']>[0],
  ): ReturnType<PdfMutationSession['deleteExistingText']> {
    this.assertOpen('delete existing PDF text');
    throwIfAborted(this.signal, 'delete existing PDF text');
    this.assertPageIndex(input.span.pageIndex);

    return eraseExistingTextSpanFromDocument(
      this.document,
      this.lib,
      {
        currentRevisionId: input.currentRevisionId,
        span: input.span,
        intent: input.intent,
        provenance: input.provenance,
        strategy: input.strategy,
        signal: this.signal,
      },
    );
  }

  async replaceMultiColumnParagraph(
    input: Parameters<PdfMutationSession['replaceMultiColumnParagraph']>[0],
  ): ReturnType<PdfMutationSession['replaceMultiColumnParagraph']> {
    this.assertOpen('replace multi-column paragraph');
    throwIfAborted(this.signal, 'replace multi-column paragraph');
    this.assertPageIndex(input.pageIndex);

    return applyMultiColumnParagraphReplacementToDocument(
      this.document,
      this.lib,
      input,
    );
  }

  async convertOcrToNativeText(
    input: Parameters<PdfMutationSession['convertOcrToNativeText']>[0],
  ): ReturnType<PdfMutationSession['convertOcrToNativeText']> {
    this.assertOpen('convert OCR text to native PDF text');
    throwIfAborted(this.signal, 'convert OCR text to native PDF text');
    this.assertPageIndex(input.pageIndex);

    return reconcileOcrTextInDocument(
      this.document,
      this.lib,
      input,
    );
  }

  async reflowCrossPageText(
    input: Parameters<PdfMutationSession['reflowCrossPageText']>[0],
  ): ReturnType<PdfMutationSession['reflowCrossPageText']> {
    this.assertOpen('reflow cross-page text');
    throwIfAborted(this.signal, 'reflow cross-page text');
    this.assertPageIndex(input.intent.sourcePageIndex);
    this.assertPageIndex(input.intent.targetPageIndex);

    return applyCrossPageFlowToDocument(
      this.document,
      this.lib,
      input,
    );
  }

  async moveExistingTextBlock(
    input: Parameters<PdfMutationSession['moveExistingTextBlock']>[0],
  ): ReturnType<PdfMutationSession['moveExistingTextBlock']> {
    this.assertOpen('move existing text frame');
    throwIfAborted(this.signal, 'move existing text frame');
    this.assertPageIndex(input.pageIndex);

    return applyMoveTextFrameToDocument(
      this.document,
      this.lib,
      { ...input, signal: this.signal },
    );
  }

  async resizeExistingTextBlock(
    input: Parameters<PdfMutationSession['resizeExistingTextBlock']>[0],
  ): ReturnType<PdfMutationSession['resizeExistingTextBlock']> {
    this.assertOpen('resize existing text frame');
    throwIfAborted(this.signal, 'resize existing text frame');
    this.assertPageIndex(input.pageIndex);

    return applyResizeTextFrameToDocument(
      this.document,
      this.lib,
      { ...input, signal: this.signal },
    );
  }

  /** Serialize a usable checkpoint without closing the parsed document. */
  beginIncrementalCheckpoint(source:Uint8Array):IncrementalPdfBaseline|null{
    this.assertOpen('begin incremental checkpoint');
    const cached=this.nextIncrementalBaseline;
    // Consume once: a failed mutation cannot authorize a later reuse.
    this.nextIncrementalBaseline=undefined;
    return cached?.originalBytes===source?cached:captureIncrementalPdfBaseline(this.document,this.lib,source);
  }

  async checkpoint(
    baseline?: IncrementalPdfBaseline | null,
    options?: { duplicateSourceBytes?: number },
  ): Promise<PdfMutationCommitResult> {
    this.assertOpen('checkpoint mutation session');
    refreshGeneratedPdfContentStreams(this.document, this.lib);
    this.nextIncrementalBaseline=undefined;
    if(baseline){
      try{
        const update=await raceWithAbort(serializeIncrementalPdfUpdate(this.document,this.lib,baseline,{retainNextBaseline:true}),this.signal,'incremental mutation checkpoint');
        this.nextIncrementalBaseline=update.nextBaseline;
        return {bytes:update.bytes,pageCount:this.document.getPageCount(),incremental:true,...(this.dependencyWarnings.length?{warnings:[...this.dependencyWarnings]}:{})};
      }catch{throwIfAborted(this.signal,'recover full mutation checkpoint');}
    }

    const objectsPerTick = duplicateCheckpointObjectsPerTick(this.document, this.lib, options?.duplicateSourceBytes);
    const bytes = await raceWithAbort(
      this.document.save({
        ...(this.preserveFieldAppearances ? { updateFieldAppearances: false } : {}),
        ...(objectsPerTick === undefined ? {} : { objectsPerTick }),
      }),
      this.signal,
      'commit PDF mutation session',
    );

    return {bytes,pageCount:this.document.getPageCount(),incremental:false,...(this.dependencyWarnings.length?{warnings:[...this.dependencyWarnings]}:{})};
  }

  async commit():Promise<PdfMutationCommitResult>{
    const result=await this.checkpoint();
    this.state='committed';
    this.retained?.publish(result.bytes,this.document,this.preserveFieldAppearances);
    return result;
  }

  async extractPages(indices:readonly number[],rebindOwners=false):Promise<PdfMutationCommitResult>{
    this.assertOpen('extract pages');
    for(const index of indices)this.assertPageIndex(index);
    const sourcePages=indices.map(index=>this.document.getPage(index));
    const output=await this.rebuildFromOrder(indices,'extract pages');
    const copied=output.getPages();
    this.dependencyWarnings.push(...transferCopiedPageLinks(this.document,output,sourcePages,copied,this.lib));
    this.dependencyWarnings.push(...transferCopiedOutlines(this.document,output,sourcePages,copied,this.lib));
    restorePageLabels(output,this.lib,transferCopiedPageLabels(undefined,capturePageLabels(this.document,this.lib),sourcePages,copied));
    if(rebindOwners)for(const page of copied)rebindCopiedPageAnnotationOwners(page,this.lib);
    const hasWidgets=output.getPages().some(page=>hasPageWidgets(page,this.lib));
    if(hasWidgets){for(const page of output.getPages())rebindCopiedPageAnnotationOwners(page,this.lib);this.dependencyWarnings.push(...adoptCopiedFormWidgets(output,output.getPages(),this.lib,this.document,sourcePages));}
    return {bytes:await raceWithAbort(output.save(hasWidgets?{updateFieldAppearances:false}:undefined),this.signal,'extract pages: save'),pageCount:output.getPageCount(),...(this.dependencyWarnings.length?{warnings:[...this.dependencyWarnings]}:{})};
  }

  async drawWorkflowText(options:Parameters<typeof PdfEditAdapter.drawTextOnPages>[1]){this.assertOpen('draw workflow text');await PdfEditAdapter.drawTextOnPagesIntoDocument(this.document,this.lib,{...options,signal:this.signal});}
  async drawWorkflowImage(options:Parameters<typeof PdfEditAdapter.insertImage>[1]){this.assertOpen('draw workflow image');await PdfEditAdapter.insertImageIntoDocument(this.document,this.lib,{...options,signal:this.signal});}
  async drawWorkflowMask(options:Parameters<typeof PdfEditAdapter.drawRedactionBoxes>[1]){this.assertOpen('draw workflow visual mask');await PdfEditAdapter.drawRedactionBoxesIntoDocument(this.document,this.lib,{...options,signal:this.signal});}

  async drawProfessionalCallouts(ops:Parameters<typeof PdfEditAdapter.drawProfessionalCallouts>[1],source:Uint8Array,serialization:'full'|'incremental'):Promise<PdfMutationCommitResult>{
    this.assertOpen('draw workflow callouts');
    const baseline=serialization==='incremental'?this.beginIncrementalCheckpoint(source):null;
    await PdfEditAdapter.drawProfessionalCalloutsIntoDocument(this.document,this.lib,ops,this.signal);
    return this.checkpoint(baseline);
  }

  dispose(): void {
    if (this.state === 'disposed') return;
    this.state = 'disposed';
    this.donorDocuments.clear();
    this.nextIncrementalBaseline=undefined;
  }

  private assertOpen(operation: string): void {
    if (this.state !== 'open') {
      throw new Error(
        `PDF mutation session is ${this.state}; cannot ${operation}.`,
      );
    }
    throwIfAborted(this.signal, operation);
  }

  private assertPageIndex(pageIndex: number): void {
    if (
      !Number.isInteger(pageIndex)
      || pageIndex < 0
      || pageIndex >= this.document.getPageCount()
    ) {
      throw new Error(
        `PDF mutation page index ${pageIndex} is outside 0..${Math.max(
          0,
          this.document.getPageCount() - 1,
        )}.`,
      );
    }
  }
}

export class PdfLibMutationEngine implements PdfMutationEngine {
  private readonly retainCommitted:boolean;
  private idle?:{bytes:Uint8Array;document:PdfLibDocument;preserveFieldAppearances:boolean};
  private generation=0;
  private releaseTimer?:ReturnType<typeof setTimeout>;
  constructor(options?:{retainCommitted?:boolean}){this.retainCommitted=options?.retainCommitted===true;}
  /** A single exclusive, exact-buffer handoff. Detached, concurrent, failed
   * and cancelled edits cannot return their mutated object to this slot. */
  clearRetained(){
    this.generation++;
    if(this.releaseTimer!==undefined)clearTimeout(this.releaseTimer);
    this.releaseTimer=undefined;this.idle=undefined;
  }
  async open(
    input: PdfMutationEngineOpenInput,
  ): Promise<PdfLibMutationSession> {
    throwIfAborted(input.signal, 'open PDF mutation session');

    const reused=this.retainCommitted&&this.idle?.bytes===input.bytes?this.idle:undefined;
    this.clearRetained();
    const lease=this.generation;
    const lib = await pdfLib();
    throwIfAborted(input.signal, 'open PDF mutation session');

    const document = reused?.document??await raceWithAbort(
      lib.PDFDocument.load(input.bytes),
      input.signal,
      'open PDF mutation session',
    );

    return new PdfLibMutationSession(
      document,
      lib,
      input.signal,
      this.retainCommitted?{
        preserveFieldAppearances:reused?.preserveFieldAppearances===true,
        publish:(bytes,parsed,preserveFieldAppearances)=>{
          if(this.generation!==lease||input.signal?.aborted)return;
          this.idle={bytes,document:parsed,preserveFieldAppearances};
          // Bound idle residency, independent of document data or user inputs.
          this.releaseTimer=setTimeout(()=>{if(this.generation===lease)this.clearRetained();},10000);
        },
      }:undefined,
    );
  }
}

export const pdfLibMutationEngine = new PdfLibMutationEngine({retainCommitted:true});

function normalizeDegrees(value: number): number {
  return ((value % 360) + 360) % 360;
}


function normalizePageIndices(
  pageIndices: readonly number[],
): number[] {
  return Array.from(new Set(pageIndices))
    .filter((pageIndex) => Number.isInteger(pageIndex))
    .sort((left, right) => left - right);
}


function pdfLibColorFromHex(
  hex: string,
  lib: PdfLibNamespace,
): import('pdf-lib').Color {
  const normalized = hex.replace('#', '').trim();
  const safe =
    normalized.length === 3
      ? normalized
          .split('')
          .map((character) => character + character)
          .join('')
      : normalized.padEnd(6, '0').slice(0, 6);

  const red = parseInt(safe.slice(0, 2), 16) / 255;
  const green = parseInt(safe.slice(2, 4), 16) / 255;
  const blue = parseInt(safe.slice(4, 6), 16) / 255;

  return lib.rgb(red, green, blue);
}
