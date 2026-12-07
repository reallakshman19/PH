import React from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ChevronLeft, Layers, GripVertical, SlidersHorizontal, ZoomIn, ZoomOut } from 'lucide-react';
import { VList, type VListHandle } from 'virtua';
import { useShallow } from 'zustand/react/shallow';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import {
  captureDocumentMutationOwner,
  isDocumentMutationOwnerCurrent,
  isDocumentSessionOwnerCurrent,
  type DocumentMutationOwner,
} from '@/core/session/mutationOwner';
import { usePdfStore } from '@/core/session/pdfStore';
import { useEditorStore } from '@/core/editor/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { getAnnotationReviewStatus } from '@/core/review/annotationReview';
import { useReviewStore } from '@/core/review/store';
import { useSearchStore } from '@/core/search/store';
import { commandBus } from '@/core/commands/bus';
import {
  materializePdfCommand,
  type CommandResources,
  type PdfCommandDraft,
} from '@/core/commands/types';
import { isOperationCancelledError, raceWithAbort } from '@/core/cancellation/operationCancellation';
import {
  admitDonorPdfFiles,
  assertAdmittedDonorSetDispatchAllowed,
  firstDonorAdmissionErrorMessage,
  type AdmittedDonorPdf,
  type AdmittedDonorSet,
} from '@/core/admission/donorPdf';
import type { PickedPdfFileSource } from '@/adapters/file/FileAdapter';
import { useToastStore } from '@/core/toast/store';
import { InsertPdfDialog } from '@/components/dialogs/InsertPdfDialog';
import { ThumbnailActionStrip } from '@/components/sidebar/thumbnails/ThumbnailActionStrip';
import { ThumbnailPopover } from '@/components/sidebar/thumbnails/ThumbnailPopover';
import { ThumbnailContextMenu } from '@/components/sidebar/thumbnails/ThumbnailContextMenu';
import { ThumbnailPageOverlay } from '@/components/sidebar/thumbnails/ThumbnailPageOverlay';
import { useThumbnailRevisionStore } from '@/core/thumbnails/thumbnailRevisionStore';
import { getBlankWriterVisiblePageCount, useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { acquireScheduledThumbnail } from '@/core/renderer/thumbnailRenderService';
import { RENDER_PRIORITIES } from '@/core/renderer/renderScheduler';

interface ThumbItem {
  pageNumber: number;
  pageWidth: number;   // PDF page width in CSS-pixel units at scale=1
  pageHeight: number;  // PDF page height in CSS-pixel units at scale=1
}

export type ThumbnailFilter = 'all' | 'annotations' | 'reviews' | 'search';
export type ThumbDensity = 'compact' | 'comfortable' | 'detailed';
export const DENSITY_HEIGHTS: Record<ThumbDensity, number> = {
  compact: 85,
  comfortable: 135,
  detailed: 195,
};

export function formatPageDimensions(width: number, height: number): string {
  if (!width || !height) return '';
  const w = Math.round(width);
  const h = Math.round(height);
  const matches = (targetW: number, targetH: number) =>
    (Math.abs(w - targetW) <= 3 && Math.abs(h - targetH) <= 3) ||
    (Math.abs(w - targetH) <= 3 && Math.abs(h - targetW) <= 3);

  if (matches(612, 792)) return 'Letter';
  if (matches(595, 842)) return 'A4';
  if (matches(612, 1008)) return 'Legal';
  if (matches(842, 1191)) return 'A3';
  if (matches(792, 1224)) return 'Tabloid';
  return `${w} × ${h} pt`;
}

function rangeInclusive(from: number, to: number): number[] {
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

type DropPosition = 'before' | 'after';
type ThumbnailDropTarget = { pageNumber: number; position: DropPosition };
type ThumbnailPageDrag = {
  owner: DocumentMutationOwner;
  // Ordinals are valid only within the captured PageGraph and byte revision.
  movingPages: readonly number[];
};

const PAGE_DRAG_TYPE = 'application/x-pdfhub-thumbnail';

function getDropPosition(event: React.DragEvent<HTMLDivElement>): DropPosition {
  const { top, height } = event.currentTarget.getBoundingClientRect();
  return event.clientY < top + height / 2 ? 'before' : 'after';
}

function buildReorderOrder(
  pageCount: number,
  movingPages: readonly number[],
  targetPage: number,
  position: DropPosition,
): number[] | null {
  const selected = new Set(movingPages);
  const remaining: number[] = [];
  const moving: number[] = [];
  for (let index = 0; index < pageCount; index += 1) {
    (selected.has(index + 1) ? moving : remaining).push(index);
  }

  const targetInRemaining = remaining.indexOf(targetPage - 1);
  if (!moving.length || targetInRemaining === -1) return null;
  const insertionIndex = targetInRemaining + (position === 'after' ? 1 : 0);
  const order = [
    ...remaining.slice(0, insertionIndex),
    ...moving,
    ...remaining.slice(insertionIndex),
  ];
  return order.some((oldIndex, newIndex) => oldIndex !== newIndex) ? order : null;
}

interface ThumbnailImageProps {
  doc: PDFDocumentProxy | null;
  documentKey: string;
  pageNumber: number;
  currentPage: number;
  pageRevision?: number;
}

const ThumbnailImage: React.FC<ThumbnailImageProps> = ({
  doc,
  documentKey,
  pageNumber,
  currentPage,
  pageRevision = 0,
}) => {
  const requestKey = `${documentKey}:${pageNumber}:${pageRevision}`;
  const [imageState, setImageState] = React.useState<{
    requestKey: string;
    imageUrl: string;
  } | null>(null);
  const imageUrl = doc && imageState?.requestKey === requestKey
    ? imageState.imageUrl
    : null;

  React.useEffect(() => {
    if (!doc) return;
    const controller = new AbortController();
    let release: (() => void) | null = null;

    const distance = Math.abs(pageNumber - currentPage);
    const priority = distance <= 2
      ? RENDER_PRIORITIES.nearbyThumbnail
      : RENDER_PRIORITIES.backgroundThumbnail;

    void acquireScheduledThumbnail({
      doc,
      documentKey,
      pageNumber,
      priority,
      signal: controller.signal,
    }).then((lease) => {
      if (controller.signal.aborted) {
        lease.release();
        return;
      }
      release = lease.release;
      setImageState({ requestKey, imageUrl: lease.value.imageUrl });
    }).catch((thumbnailError) => {
      if (!controller.signal.aborted && !isOperationCancelledError(thumbnailError)) {
        setImageState(null);
      }
    });

    return () => {
      controller.abort('Thumbnail left the virtualized viewport');
      release?.();
    };
  }, [doc, requestKey, pageNumber, currentPage, documentKey, pageRevision]);

  if (!imageUrl) {
    return <div className="h-full w-full animate-pulse bg-slate-100 dark:bg-slate-900" />;
  }

  return (
    <img
      src={imageUrl}
      alt={`Thumbnail for page ${pageNumber}`}
      draggable={false}
      // The card owns native drag-and-drop. A hit on a non-draggable img
      // otherwise prevents Chromium from starting its ancestor's drag.
      style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain', objectPosition: 'top center', pointerEvents: 'none' }}
    />
  );
};

const ThumbnailSidebar: React.FC<{ onCollapse?: () => void }> = ({ onCollapse }) => {
  const {
    workingBytes,
    documentKey,
    pageGraph,
    viewState,
    setPage,
    selectedPages,
    setSelectedPages,
    toggleSelectedPage,
  } = useSessionStore(useShallow((state) => ({
    workingBytes: state.workingBytes,
    documentKey: state.documentKey,
    pageGraph: state.pageGraph,
    viewState: state.viewState,
    setPage: state.setPage,
    selectedPages: state.selectedPages,
    setSelectedPages: state.setSelectedPages,
    toggleSelectedPage: state.toggleSelectedPage,
  })));
  const sessionGeneration = getDocumentSessionGeneration();
  // A PDF revision commits before the matching renderer finishes loading.
  // Only that renderer may populate the thumbnail cache for the revision.
  const pdfDoc = usePdfStore(({ pdfDoc, pdfRenderBasis }) => (
    pdfRenderBasis && pdfRenderBasis.documentKey === documentKey && pdfRenderBasis.workingBytes === workingBytes
      && pdfRenderBasis.sessionGeneration === sessionGeneration ? pdfDoc : null
  ));
  const addToast = useToastStore((state) => state.addToast);
  const { setSidebarTab } = useEditorStore(useShallow((state) => ({
    setSidebarTab: state.setSidebarTab,
  })));
  const { annotations } = useAnnotationStore(useShallow((state) => ({
    annotations: state.annotations,
  })));
  const hideResolved = useReviewStore((state) => state.hideResolved);
  const previewAnnotations = React.useMemo(() => hideResolved
    ? annotations.filter((item) => item.data.review?.status !== 'resolved') : annotations,
  [annotations, hideResolved]);
  const { hits } = useSearchStore(useShallow((state) => ({
    hits: state.hits,
  })));
  const writerElements = useWriterV2Store((state) => state.elements);
  const writerDocumentMeta = useWriterV2Store((state) => state.documentMeta);
  const blankWriterVisiblePageCount = useWriterV2Store(getBlankWriterVisiblePageCount);
  const activeBlankPage = useWriterV2Store((state) => state.activeBlankPage);
  const setActiveBlankPage = useWriterV2Store((state) => state.setActiveBlankPage);
  const addBlankWriterPage = useWriterV2Store((state) => state.addBlankWriterPage);
  const duplicateBlankWriterPage = useWriterV2Store((state) => state.duplicateBlankWriterPage);
  const deleteBlankWriterPage = useWriterV2Store((state) => state.deleteBlankWriterPage);
  const pageRevisions = useThumbnailRevisionStore((state) => state.pageRevisions);
  const globalRevision = useThumbnailRevisionStore((state) => state.globalRevision);

  const [legacyMetadata, setLegacyMetadata] = React.useState<{ doc: PDFDocumentProxy; thumbs: ThumbItem[] } | null>(null);
  const legacyThumbs = legacyMetadata?.doc === pdfDoc ? legacyMetadata.thumbs : null;
  const thumbs = React.useMemo(() => pageGraph?.pages.map((page, index) => {
    const rotated = page.rotation === 90 || page.rotation === 270;
    return {
      pageNumber: index + 1,
      pageWidth: rotated ? page.height : page.width,
      pageHeight: rotated ? page.width : page.height,
    };
  }) ?? legacyThumbs ?? [], [pageGraph, legacyThumbs]);
  const loading = !pageGraph && pdfDoc !== null && legacyThumbs === null;
  const vlistRef = React.useRef<VListHandle>(null);
  // thumbHeight controls the pixel height of the thumbnail image area (sm/md/lg)
  const [thumbDensity, setThumbDensity] = React.useState<ThumbDensity>('compact');
  const [thumbHeight, setThumbHeight] = React.useState(DENSITY_HEIGHTS.compact);
  const THUMB_MIN = 60;
  const THUMB_MAX = 260;
  const THUMB_STEP = 35;
  const pageDrag = React.useRef<ThumbnailPageDrag | null>(null);
  const [internalDragOver, setInternalDragOver] = React.useState<ThumbnailDropTarget | null>(null);
  const [externalDragOver, setExternalDragOver] = React.useState<ThumbnailDropTarget | null>(null);
  const [stagedInsert, setStagedInsert] = React.useState<{
    donor: AdmittedDonorPdf;
    admittedSet: AdmittedDonorSet;
    controller: AbortController;
    documentKey: string;
    targetPage: number;
    initialPlacement: 'before' | 'after';
  } | null>(null);
  const donorOperationRef = React.useRef<AbortController | null>(null);
  const [contextMenu, setContextMenu] = React.useState<{
    x: number;
    y: number;
    page: number;
  } | null>(null);
  const lastSelectedPageRef = React.useRef<number | null>(null);

  const [thumbnailFilter, setThumbnailFilter] = React.useState<ThumbnailFilter>('all');
  const [prevDocumentKey, setPrevDocumentKey] = React.useState(documentKey);
  if (prevDocumentKey !== documentKey) {
    setPrevDocumentKey(documentKey);
    setThumbnailFilter('all');
  }

  const listContainerRef = React.useRef<HTMLDivElement>(null);
  const scrollAnimationRef = React.useRef<number | null>(null);
  const scrollSpeedRef = React.useRef<number>(0);

  const stopAutoScroll = React.useCallback(() => {
    if (scrollAnimationRef.current !== null) {
      cancelAnimationFrame(scrollAnimationRef.current);
      scrollAnimationRef.current = null;
    }
    scrollSpeedRef.current = 0;
  }, []);

  const startAutoScroll = React.useCallback((speed: number) => {
    scrollSpeedRef.current = speed;
    if (scrollAnimationRef.current !== null) return;

    const scrollLoop = () => {
      if (scrollSpeedRef.current !== 0 && vlistRef.current) {
        if (typeof vlistRef.current.scrollBy === 'function') {
          vlistRef.current.scrollBy(scrollSpeedRef.current);
        }
        scrollAnimationRef.current = requestAnimationFrame(scrollLoop);
      } else {
        scrollAnimationRef.current = null;
      }
    };
    scrollAnimationRef.current = requestAnimationFrame(scrollLoop);
  }, []);

  const clearDrag = React.useCallback(() => {
    pageDrag.current = null;
    setInternalDragOver(null);
    setExternalDragOver(null);
    stopAutoScroll();
  }, [stopAutoScroll]);

  React.useEffect(() => {
    const handleGlobalDragEnd = clearDrag;
    window.addEventListener('dragend', handleGlobalDragEnd);
    window.addEventListener('drop', handleGlobalDragEnd);
    return () => {
      window.removeEventListener('dragend', handleGlobalDragEnd);
      window.removeEventListener('drop', handleGlobalDragEnd);
      stopAutoScroll();
    };
  }, [clearDrag, stopAutoScroll]);

  const pageCount = thumbs.length;

  const annotationCountByPage = React.useMemo(() => {
    const counts: Record<number, number> = {};
    annotations.forEach((annotation) => {
      counts[annotation.pageNumber] = (counts[annotation.pageNumber] ?? 0) + 1;
    });
    return counts;
  }, [annotations]);

  const unresolvedCountByPage = React.useMemo(() => {
    const counts: Record<number, number> = {};
    annotations.forEach((annotation) => {
      const status = getAnnotationReviewStatus(annotation);
      if (status === 'resolved') return;
      counts[annotation.pageNumber] = (counts[annotation.pageNumber] ?? 0) + 1;
    });
    return counts;
  }, [annotations]);

  const rejectedCountByPage = React.useMemo(() => {
    const counts: Record<number, number> = {};
    annotations.forEach((annotation) => {
      const status = getAnnotationReviewStatus(annotation);
      if (status === 'rejected') {
        counts[annotation.pageNumber] = (counts[annotation.pageNumber] ?? 0) + 1;
      }
    });
    return counts;
  }, [annotations]);

  const reviewHeatByPage = React.useMemo(() => {
    const heatMap: Record<number, 'rejected' | 'open' | null> = {};
    annotations.forEach((annotation) => {
      const status = getAnnotationReviewStatus(annotation);
      const current = heatMap[annotation.pageNumber];
      if (status === 'rejected') {
        heatMap[annotation.pageNumber] = 'rejected';
      } else if (status === 'open' && current !== 'rejected') {
        heatMap[annotation.pageNumber] = 'open';
      }
    });
    return heatMap;
  }, [annotations]);

  const searchHitCountByPage = React.useMemo(() => {
    const counts: Record<number, number> = {};
    hits.forEach((hit) => {
      counts[hit.pageNumber] = (counts[hit.pageNumber] ?? 0) + 1;
    });
    return counts;
  }, [hits]);

  const annotatedPageCount = React.useMemo(() => {
    return thumbs.filter((thumb) => (annotationCountByPage[thumb.pageNumber] ?? 0) > 0).length;
  }, [thumbs, annotationCountByPage]);

  const reviewedPageCount = React.useMemo(() => {
    return thumbs.filter((thumb) => (unresolvedCountByPage[thumb.pageNumber] ?? 0) > 0).length;
  }, [thumbs, unresolvedCountByPage]);

  const searchPageCount = React.useMemo(() => {
    return thumbs.filter((thumb) => (searchHitCountByPage[thumb.pageNumber] ?? 0) > 0).length;
  }, [thumbs, searchHitCountByPage]);

  const filteredThumbs = React.useMemo(() => {
    // Reference annotations, writer elements and global revision so Virtua row cache reflects updates
    if (globalRevision < 0 || annotations.length < 0 || writerElements.length < 0) return thumbs;
    const list = thumbnailFilter === 'all'
      ? thumbs
      : thumbs.filter((thumb) => {
          if (thumbnailFilter === 'annotations') {
            return (annotationCountByPage[thumb.pageNumber] ?? 0) > 0;
          }
          if (thumbnailFilter === 'reviews') {
            return (unresolvedCountByPage[thumb.pageNumber] ?? 0) > 0;
          }
          if (thumbnailFilter === 'search') {
            return (searchHitCountByPage[thumb.pageNumber] ?? 0) > 0;
          }
          return true;
        });
    return [...list];
  }, [
    thumbs,
    thumbnailFilter,
    annotationCountByPage,
    unresolvedCountByPage,
    searchHitCountByPage,
    globalRevision,
    annotations,
    writerElements,
  ]);

  React.useEffect(() => {
    if (filteredThumbs.length > 0) {
      const filteredIndex = filteredThumbs.findIndex((t) => t.pageNumber === viewState.currentPage);
      if (filteredIndex !== -1) {
        vlistRef.current?.scrollToIndex(filteredIndex, { align: 'nearest' });
      }
    }
  }, [viewState.currentPage, filteredThumbs]);

  React.useEffect(() => {
    // Single-page actions follow the viewer. A deliberately selected block
    // belongs to the sidebar; layout/scroll updates must not replace it.
    if (viewState.currentPage && selectedPages.length <= 1
        && selectedPages[0] !== viewState.currentPage) {
      setSelectedPages([viewState.currentPage]);
    }
  }, [viewState.currentPage, selectedPages, setSelectedPages]);

  React.useEffect(() => {
    if (!workingBytes || !pdfDoc || pageGraph) return;
    const controller = new AbortController();

    const loadPageMetadata = async () => {
      try {
        const result: ThumbItem[] = [];
        const metadataBatchSize = 8;
        for (let start = 1; start <= pdfDoc.numPages; start += metadataBatchSize) {
          if (controller.signal.aborted) break;
          const pageNumbers = Array.from(
            { length: Math.min(metadataBatchSize, pdfDoc.numPages - start + 1) },
            (_, index) => start + index,
          );
          const batch = await Promise.all(pageNumbers.map(async (pageNumber) => {
            const pagePromise = pdfDoc.getPage(pageNumber);
            const page = await raceWithAbort(
              pagePromise,
              controller.signal,
              `load PDF page ${pageNumber} metadata for thumbnail sidebar`,
              () => {
                void pagePromise
                  .then((latePage) => latePage.cleanup())
                  .catch(() => undefined);
              },
            );
            try {
              const viewport = page.getViewport({ scale: 1 });
              return {
                pageNumber,
                pageWidth: viewport.width,
                pageHeight: viewport.height,
              };
            } finally {
              page.cleanup();
            }
          }));
          result.push(...batch);
        }
        if (!controller.signal.aborted) setLegacyMetadata({ doc: pdfDoc, thumbs: result });
      } catch (thumbnailError) {
        if (!controller.signal.aborted && !isOperationCancelledError(thumbnailError)) {
          setLegacyMetadata({ doc: pdfDoc, thumbs: [] });
        }
      }
    };

    void loadPageMetadata();
    return () => controller.abort('Thumbnail metadata changed or unmounted');
  }, [workingBytes, pdfDoc, pageGraph]);

  const applySelection = (
    event: React.MouseEvent<HTMLDivElement> | React.KeyboardEvent<HTMLDivElement>,
    pageNumber: number,
  ) => {
    const isToggle = event.metaKey || event.ctrlKey;
    const isRange = event.shiftKey;

    if (isRange) {
      const anchor = lastSelectedPageRef.current ?? viewState.currentPage;
      let range: number[];
      if (thumbnailFilter !== 'all') {
        const anchorIdx = filteredThumbs.findIndex((t) => t.pageNumber === anchor);
        const currentIdx = filteredThumbs.findIndex((t) => t.pageNumber === pageNumber);
        if (anchorIdx !== -1 && currentIdx !== -1) {
          const start = Math.min(anchorIdx, currentIdx);
          const end = Math.max(anchorIdx, currentIdx);
          range = filteredThumbs.slice(start, end + 1).map((t) => t.pageNumber);
        } else {
          range = [pageNumber];
        }
      } else {
        range = rangeInclusive(anchor, pageNumber);
      }
      const nextSelection = isToggle
        ? Array.from(new Set([...selectedPages, ...range])).sort((left, right) => left - right)
        : range;
      setSelectedPages(nextSelection);
      setPage(pageNumber);
      lastSelectedPageRef.current = pageNumber;
      return;
    }

    if (isToggle) {
      toggleSelectedPage(pageNumber);
      lastSelectedPageRef.current = pageNumber;
      return;
    }

    setSelectedPages([pageNumber]);
    setPage(pageNumber);
    lastSelectedPageRef.current = pageNumber;
  };

  const handleDrop = async (targetPage: number, position: DropPosition) => {
    const drag = pageDrag.current;
    clearDrag();
    if (!drag || !documentKey || thumbnailFilter !== 'all') return;

    if (!isDocumentMutationOwnerCurrent(drag.owner) || drag.owner.session.pageGraph !== pageGraph) {
      addToast({
        type: 'info',
        title: 'Reorder Cancelled',
        message: 'The document changed during the drag. Drag the thumbnails again.',
      });
      return;
    }

    const order = buildReorderOrder(pageCount, drag.movingPages, targetPage, position);
    if (!order) return;

    const result = await commandBus.execute({
      command: materializePdfCommand(
        { type: 'REORDER_PAGES_BY_ORDER', payload: { order } },
        'thumbnail-menu',
        documentKey,
      ),
    });

    if (!result.success) {
      if (result.error?.code !== 'CANCELLED') {
        addToast({ type: 'error', title: 'Page move blocked', message: result.error?.message ?? result.message });
      }
      return;
    }
    if (result.outcome === 'recovered') return;
    if (isDocumentSessionOwnerCurrent(drag.owner)
        && result.nextBytes === useSessionStore.getState().workingBytes) {
      const movingSet = new Set(drag.movingPages);
      const nextSelectedPages = order.flatMap((oldIndex, newIndex) =>
        movingSet.has(oldIndex + 1) ? [newIndex + 1] : []);
      setSelectedPages(nextSelectedPages);
      const firstMovedPage = nextSelectedPages[0] ?? targetPage;
      lastSelectedPageRef.current = firstMovedPage;
      setPage(firstMovedPage);
    }
  };

  React.useEffect(() => {
    return () => {
      donorOperationRef.current?.abort('thumbnail sidebar unmounted');
      donorOperationRef.current = null;
    };
  }, []);

  const handleCloseInsertDialog = () => {
    if (stagedInsert) {
      stagedInsert.controller.abort('insert dialog cancelled');
      if (donorOperationRef.current === stagedInsert.controller) {
        donorOperationRef.current = null;
      }
      setStagedInsert(null);
    }
  };

  const executeInsertPdf = async (config: {
    donorPageIndices?: number[];
    placement: 'before' | 'after';
    targetPage: number;
  }) => {
    if (!stagedInsert) return;
    const { donor, controller, documentKey: expectedDocumentKey } = stagedInsert;
    const atIndex = config.placement === 'before'
      ? config.targetPage - 1
      : config.targetPage;
    const count = config.donorPageIndices?.length ?? donor.pageCount;

    try {
      assertAdmittedDonorSetDispatchAllowed(
        stagedInsert.admittedSet,
        {
          ownerDocumentKey: expectedDocumentKey,
          signal: controller.signal,
        },
      );

      const commandDraft: PdfCommandDraft = {
        type: 'INSERT_PAGES',
        payload: {
          atIndex,
          donorResourceId: 'donor:0',
          donorPageIndices: config.donorPageIndices,
        },
      };

      const resources: CommandResources = {
        donors: {
          'donor:0': donor,
        },
      };

      const result = await commandBus.execute({
        command: materializePdfCommand(commandDraft, 'thumbnail-menu', expectedDocumentKey),
        signal: controller.signal,
        resources,
      });

      if (!result.success) {
        addToast({
          type: 'error',
          title: 'Insert Pages Failed',
          message: result.error?.message ?? 'Failed to insert pages from PDF.',
        });
      } else {
        addToast({
          type: 'success',
          title: 'Pages Inserted',
          message: `Inserted ${count} page(s) from ${donor.fileName} ${config.placement} page ${config.targetPage}.`,
        });
      }
    } catch (err) {
      if (isOperationCancelledError(err)) return;
      addToast({
        type: 'error',
        title: 'Insert Pages Failed',
        message: err instanceof Error ? err.message : 'An error occurred during insertion.',
      });
    } finally {
      if (donorOperationRef.current === controller) {
        donorOperationRef.current = null;
      }
      setStagedInsert(null);
    }
  };

  const handleExternalFileDrop = async (
    files: FileList | File[],
    targetPage: number,
    position: 'before' | 'after',
  ) => {
    if (!workingBytes) return;

    const fileList = Array.from(files);
    const pdfFiles = fileList.filter(
      (file) => file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf',
    );

    if (pdfFiles.length === 0) {
      addToast({
        type: 'error',
        title: 'Unsupported File',
        message: 'Please drop a valid PDF file (.pdf).',
      });
      return;
    }

    const owner = captureDocumentMutationOwner();
    const expectedDocumentKey = owner.session.documentKey;
    if (!expectedDocumentKey || expectedDocumentKey !== documentKey) return;
    const isContextCurrent = () => isDocumentMutationOwnerCurrent(owner);
    const controller = new AbortController();
    donorOperationRef.current?.abort('superseded by newer drag-drop donor operation');
    donorOperationRef.current = controller;

    const sources: PickedPdfFileSource[] = pdfFiles.map((file) => ({ file }));

    let staged = false;
    try {
      const result = await admitDonorPdfFiles(
        sources,
        'THUMBNAIL_DRAG_DROP',
        sources.length > 1 ? 'MERGE_PDF' : 'INSERT_PAGES',
        {
          signal: controller.signal,
          ownerDocumentKey: expectedDocumentKey,
          isContextCurrent,
        },
      );

      if (controller.signal.aborted) return;

      if (result.outcome !== 'ACCEPTED') {
        addToast({
          type: 'error',
          title: 'Insert PDF Failed',
          message: firstDonorAdmissionErrorMessage(result) ?? 'The dropped PDF could not be admitted.',
        });
        return;
      }

      if (result.value.donors.length === 0) return;

      if (result.value.donors.length === 1) {
        const donor = result.value.donors[0]!;
        staged = true;
        setStagedInsert({
          donor,
          admittedSet: result.value,
          controller,
          documentKey: expectedDocumentKey,
          targetPage,
          initialPlacement: position,
        });
      } else {
        assertAdmittedDonorSetDispatchAllowed(result.value, {
          ownerDocumentKey: expectedDocumentKey,
          isContextCurrent,
          signal: controller.signal,
        });
        const donors = result.value.donors;
        const donorResourceIds = donors.map((_, index) => `donor:${index}`);
        const insertResult = await commandBus.execute({
          command: materializePdfCommand(
            {
              type: 'MERGE_PDF',
              payload: { atIndex: position === 'before' ? targetPage - 1 : targetPage, donorResourceIds },
            },
            'thumbnail-drag-drop',
            expectedDocumentKey,
          ),
          signal: controller.signal,
          resources: {
            donors: Object.fromEntries(donors.map((donor, index) => [donorResourceIds[index], donor])),
          },
        });
        if (!insertResult.success) {
          throw new Error(insertResult.error?.message ?? 'Failed to insert dropped PDF pages.');
        }
        const totalPagesInserted = donors.reduce((total, donor) => total + donor.pageCount, 0);
        addToast({
          type: 'success',
          title: 'Batch PDFs Inserted',
          message: `Inserted ${totalPagesInserted} pages from ${donors.length} PDF files.`,
        });
      }
    } catch (err) {
      if (isOperationCancelledError(err)) return;
      addToast({
        type: 'error',
        title: 'Insert PDF Failed',
        message: err instanceof Error ? err.message : 'Failed to admit dropped PDF.',
      });
    } finally {
      if (!staged && donorOperationRef.current === controller) donorOperationRef.current = null;
    }
  };

  const handleContextMenu = (
    event: React.MouseEvent<HTMLDivElement>,
    pageNumber: number,
  ) => {
    event.preventDefault();
    if (!selectedPages.includes(pageNumber)) {
      setSelectedPages([pageNumber]);
      setPage(pageNumber);
      lastSelectedPageRef.current = pageNumber;
    }
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      page: pageNumber,
    });
  };

  const handleKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>,
    pageNumber: number,
  ) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      applySelection(event, pageNumber);
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const currentFilteredIndex = filteredThumbs.findIndex((t) => t.pageNumber === pageNumber);
      if (currentFilteredIndex !== -1 && currentFilteredIndex < filteredThumbs.length - 1) {
        const nextTargetPage = filteredThumbs[currentFilteredIndex + 1]?.pageNumber;
        const nextThumb = document.getElementById(`thumbnail-${nextTargetPage}`);
        nextThumb?.focus();
      } else if (currentFilteredIndex === -1 && pageNumber < pageCount) {
        const nextThumb = document.getElementById(`thumbnail-${pageNumber + 1}`);
        nextThumb?.focus();
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      const currentFilteredIndex = filteredThumbs.findIndex((t) => t.pageNumber === pageNumber);
      if (currentFilteredIndex > 0) {
        const prevTargetPage = filteredThumbs[currentFilteredIndex - 1]?.pageNumber;
        const prevThumb = document.getElementById(`thumbnail-${prevTargetPage}`);
        prevThumb?.focus();
      } else if (currentFilteredIndex === -1 && pageNumber > 1) {
        const prevThumb = document.getElementById(`thumbnail-${pageNumber - 1}`);
        prevThumb?.focus();
      }
      return;
    }

    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      const target = event.currentTarget.getBoundingClientRect();
      setContextMenu({
        x: target.left + 40,
        y: target.top + 16,
        page: pageNumber,
      });
    }
  };

  const handleListDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!listContainerRef.current) return;
    if (!event.dataTransfer.types.includes('Files') &&
        (!pageDrag.current || !event.dataTransfer.types.includes(PAGE_DRAG_TYPE))) {
      stopAutoScroll();
      return;
    }
    const rect = listContainerRef.current.getBoundingClientRect();
    const mouseY = event.clientY;
    const edgeThreshold = 48;

    if (mouseY >= rect.top && mouseY < rect.top + edgeThreshold) {
      const distance = Math.max(0, mouseY - rect.top);
      const speed = -Math.max(4, Math.round((1 - distance / edgeThreshold) * 14));
      startAutoScroll(speed);
    } else if (mouseY <= rect.bottom && mouseY > rect.bottom - edgeThreshold) {
      const distance = Math.max(0, rect.bottom - mouseY);
      const speed = Math.max(4, Math.round((1 - distance / edgeThreshold) * 14));
      startAutoScroll(speed);
    } else {
      stopAutoScroll();
    }
  };

  if (!workingBytes) {
    if (writerDocumentMeta?.mode === 'blankDocument') {
      const manualPageCount = writerDocumentMeta.pageCount;
      const blankCount = blankWriterVisiblePageCount;
      const hasFlow = writerElements.some(element => element.flowToPages === true && !element.hidden);
      const { width: pageWidth, height: pageHeight, backgroundColor } = writerDocumentMeta.pageSetup;
      const aspectRatio = pageWidth > 0 && pageHeight > 0 ? pageWidth / pageHeight : 0.707;
      const thumbWidthPx = 112;
      const thumbHeightPx = Math.round(thumbWidthPx / aspectRatio);

      return (
        <div
          data-testid="blank-doc-thumbnail-sidebar"
          className="h-full flex flex-col bg-slate-50 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0">
            <div className="flex items-center gap-2">
              <Layers className="w-3.5 h-3.5 text-slate-500" />
              <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">
                Pages ({blankCount})
              </span>
            </div>
            <button
              type="button"
              data-testid="blank-thumb-add-page-btn"
              onClick={() => addBlankWriterPage()}
              disabled={hasFlow}
              title={hasFlow ? 'Turn off Auto-flow before adding a manual page after the story' : undefined}
              className="text-[11px] font-medium px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors cursor-pointer"
            >
              + Page
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {Array.from({ length: blankCount }, (_, idx) => {
              const pageNumber = idx + 1;
              const isActive = activeBlankPage === pageNumber;
              const generated = idx >= manualPageCount;
              const controlsDisabled = hasFlow && idx >= manualPageCount - 1;
              return (
                <div
                  key={`blank-thumb-${idx}`}
                  data-testid={`blank-thumb-card-${pageNumber}`}
                  onClick={() => setActiveBlankPage(pageNumber)}
                  className={`group flex flex-col items-center p-2 rounded-lg border transition-all cursor-pointer ${
                    isActive
                      ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/30 ring-1 ring-blue-500'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div
                    className="relative shadow-sm border border-slate-200 dark:border-slate-700 overflow-hidden"
                    style={{
                      width: thumbWidthPx,
                      height: thumbHeightPx,
                      background: backgroundColor ?? '#ffffff',
                    }}
                  >
                    {generated && <span className="absolute inset-x-2 top-3 text-[10px] text-slate-500">Auto-flow continuation</span>}
                    <ThumbnailPageOverlay
                      pageNumber={pageNumber}
                      pageWidth={pageWidth}
                      pageHeight={pageHeight}
                      annotations={[]}
                      writerElements={writerElements}
                    />
                  </div>
                  <div className="mt-1.5 w-full flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400 px-1">
                    <span className="font-mono font-medium">Page {pageNumber}</span>
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button
                        type="button"
                        title="Duplicate page"
                        disabled={controlsDisabled}
                        onClick={(e) => {
                          e.stopPropagation();
                          duplicateBlankWriterPage(idx);
                        }}
                        className="px-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-[10px]"
                      >
                        Dup
                      </button>
                      {manualPageCount > 1 && (
                        <button
                          type="button"
                          title="Delete page"
                          disabled={controlsDisabled}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteBlankWriterPage(idx);
                          }}
                          className="px-1 rounded hover:bg-rose-100 dark:hover:bg-rose-950/50 text-rose-600 dark:text-rose-400 text-[10px]"
                        >
                          Del
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    return (
      <div className="h-full flex items-center justify-center p-4">
        <div className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 text-center">
          <div className="mx-auto mb-3 h-10 w-10 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 flex items-center justify-center">
            <Layers className="w-5 h-5" />
          </div>
          <div className="text-sm font-medium text-slate-800 dark:text-slate-100">Pages</div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Open a PDF to generate thumbnails and reorder pages.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 flex flex-col">
      <div data-testid="pages-pane-header" className="relative z-10 flex h-10 shrink-0 items-center gap-0.5 border-b border-slate-200 bg-white px-1.5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="min-w-0 flex-1 truncate pl-1 text-xs font-semibold text-slate-800 dark:text-slate-100" title={thumbs.length + ' pages'}>Pages <span className="font-normal text-slate-500">{thumbs.length}</span></h2>
        <ThumbnailPopover label="Thumbnail display and filters" icon={<SlidersHorizontal size={15} />}
          active={thumbnailFilter !== 'all'}>
          <div className="mb-1 text-xs font-medium">Thumbnail size</div>
          <div className="flex flex-wrap items-center gap-1">
        {/* Filmstrip density presets */}
        <div className="flex items-center rounded border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800 text-xs">
          <button
            type="button"
            data-testid="density-compact"
            aria-pressed={thumbDensity === 'compact'}
            title="Compact density (85px)"
            onClick={() => {
              setThumbDensity('compact');
              setThumbHeight(DENSITY_HEIGHTS.compact);
            }}
            className={`px-1.5 py-0.5 rounded text-[11px] font-medium transition-colors ${
              thumbDensity === 'compact'
                ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Compact
          </button>
          <button
            type="button"
            data-testid="density-comfortable"
            aria-pressed={thumbDensity === 'comfortable'}
            title="Comfortable density (135px)"
            onClick={() => {
              setThumbDensity('comfortable');
              setThumbHeight(DENSITY_HEIGHTS.comfortable);
            }}
            className={`px-1.5 py-0.5 rounded text-[11px] font-medium transition-colors ${
              thumbDensity === 'comfortable'
                ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Medium
          </button>
          <button
            type="button"
            data-testid="density-detailed"
            aria-pressed={thumbDensity === 'detailed'}
            title="Detailed density (195px)"
            onClick={() => {
              setThumbDensity('detailed');
              setThumbHeight(DENSITY_HEIGHTS.detailed);
            }}
            className={`px-1.5 py-0.5 rounded text-[11px] font-medium transition-colors ${
              thumbDensity === 'detailed'
                ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Large
          </button>
        </div>
        {/* Thumbnail size controls */}
        <button
          type="button"
          className="border border-slate-200 bg-white text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          aria-label="Smaller thumbnails"
          title="Smaller thumbnails"
          disabled={thumbHeight <= THUMB_MIN}
          onClick={() => {
            setThumbHeight(h => {
              const next = Math.max(THUMB_MIN, h - THUMB_STEP);
              if (next <= DENSITY_HEIGHTS.compact) setThumbDensity('compact');
              else if (next <= DENSITY_HEIGHTS.comfortable) setThumbDensity('comfortable');
              else setThumbDensity('detailed');
              return next;
            });
          }}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: 22, height: 22, borderRadius: 4,

            cursor: thumbHeight <= THUMB_MIN ? 'not-allowed' : 'pointer',
          }}
        >
          <ZoomOut size={12} />
        </button>
        <button
          type="button"
          className="border border-slate-200 bg-white text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          aria-label="Larger thumbnails"
          title="Larger thumbnails"
          disabled={thumbHeight >= THUMB_MAX}
          onClick={() => {
            setThumbHeight(h => {
              const next = Math.min(THUMB_MAX, h + THUMB_STEP);
              if (next >= DENSITY_HEIGHTS.detailed) setThumbDensity('detailed');
              else if (next <= DENSITY_HEIGHTS.compact) setThumbDensity('compact');
              else setThumbDensity('comfortable');
              return next;
            });
          }}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: 22, height: 22, borderRadius: 4,

            cursor: thumbHeight >= THUMB_MAX ? 'not-allowed' : 'pointer',
          }}
        >
          <ZoomIn size={12} />
        </button>

          </div>
          <div className="mb-1 mt-2 text-xs font-medium">Show pages</div>
      {/* Filmstrip filter bar */}
      <div
        data-testid="thumbnail-filter-bar"
        className="flex flex-wrap items-center gap-1 pb-1 text-[11px]"
      >
        <button
          type="button"
          data-testid="filter-pill-all"
          data-dismiss-popover
          onClick={() => setThumbnailFilter('all')}
          className={`px-2 py-0.5 rounded-full font-medium transition-colors shrink-0 ${
            thumbnailFilter === 'all'
              ? 'bg-blue-600 text-white'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          All ({thumbs.length})
        </button>
        <button
          type="button"
          data-testid="filter-pill-annotations"
          data-dismiss-popover
          onClick={() => setThumbnailFilter('annotations')}
          className={`px-2 py-0.5 rounded-full font-medium transition-colors shrink-0 ${
            thumbnailFilter === 'annotations'
              ? 'bg-blue-600 text-white'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          Annotated ({annotatedPageCount})
        </button>
        <button
          type="button"
          data-testid="filter-pill-reviews"
          data-dismiss-popover
          onClick={() => setThumbnailFilter('reviews')}
          className={`px-2 py-0.5 rounded-full font-medium transition-colors shrink-0 ${
            thumbnailFilter === 'reviews'
              ? 'bg-blue-600 text-white'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          Reviewed ({reviewedPageCount})
        </button>
        <button
          type="button"
          data-testid="filter-pill-search"
          data-dismiss-popover
          onClick={() => setThumbnailFilter('search')}
          className={`px-2 py-0.5 rounded-full font-medium transition-colors shrink-0 ${
            thumbnailFilter === 'search'
              ? 'bg-blue-600 text-white'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          Search ({searchPageCount})
        </button>
      </div>


          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Shift-click for a range; Ctrl/Cmd-click to add or remove a page.</p>
        </ThumbnailPopover>
        <ThumbnailActionStrip selectedPages={selectedPages} currentPage={viewState.currentPage} compact />
        {onCollapse && <button type="button" data-testid="sidebar-collapse-btn" aria-label="Collapse left pane" title="Collapse left pane"
          className="grid size-8 shrink-0 place-items-center rounded text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={onCollapse}><ChevronLeft size={15} /></button>}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-1.5 pt-1">
      {/* Active filter status pill & reset */}
      {thumbnailFilter !== 'all' && (
        <div
          data-testid="filter-status-banner"
          className="flex items-center justify-between px-2.5 py-1 mb-2 text-xs rounded bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 shrink-0"
        >
          <span>
            Showing {filteredThumbs.length} of {thumbs.length} pages
          </span>
          <button
            type="button"
            data-testid="filter-reset-button"
            onClick={() => setThumbnailFilter('all')}
            className="font-medium underline hover:text-blue-900 dark:hover:text-blue-100 ml-2"
          >
            Reset
          </button>
        </div>
      )}

      {loading && <div className="text-sm text-slate-500 shrink-0 mb-3">Generating thumbnails...</div>}

      <div
        ref={listContainerRef}
        data-thumbnail-list
        onDragOver={handleListDragOver}
        onDragLeave={(event) => {
          const relatedTarget = event.relatedTarget as Node | null;
          if (!listContainerRef.current?.contains(relatedTarget)) {
            stopAutoScroll();
          }
        }}
        onDrop={() => stopAutoScroll()}
        className="flex-1 overflow-hidden"
      >
        {filteredThumbs.length === 0 ? (
          <div
            data-testid="no-filtered-pages-message"
            className="text-center py-8 text-xs text-slate-500 dark:text-slate-400"
          >
            No pages match the active filter.
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setThumbnailFilter('all')}
                className="text-blue-600 dark:text-blue-400 underline font-medium"
              >
                Show all pages
              </button>
            </div>
          </div>
        ) : (
          <VList ref={vlistRef} data={filteredThumbs}>
          {(thumb) => {
            const active = thumb.pageNumber === viewState.currentPage;
            const selected = selectedPages.includes(thumb.pageNumber);
            const annotationCount = annotationCountByPage[thumb.pageNumber] ?? 0;
            const unresolvedCount = unresolvedCountByPage[thumb.pageNumber] ?? 0;
            const rejectedCount = rejectedCountByPage[thumb.pageNumber] ?? 0;
            const reviewHeat = reviewHeatByPage[thumb.pageNumber] ?? null;
            const searchHitCount = searchHitCountByPage[thumb.pageNumber] ?? 0;
            const logicalLabel =
              pageGraph?.pages[thumb.pageNumber - 1]?.logicalLabel;
            const showLogicalLabel =
              logicalLabel !== undefined
              && logicalLabel !== String(thumb.pageNumber);

            const pageNode = pageGraph?.pages[thumb.pageNumber - 1];
            const rotation = pageNode?.rotation ?? 0;
            const dimensionsText = formatPageDimensions(
              pageNode?.width ?? thumb.pageWidth,
              pageNode?.height ?? thumb.pageHeight,
            );

            const aspectRatio = thumb.pageWidth && thumb.pageHeight ? thumb.pageWidth / thumb.pageHeight : 0.707;
            const calculatedWidth = thumbHeight * aspectRatio;
            const isTargetedByExternal = externalDragOver?.pageNumber === thumb.pageNumber;
            const isTargetedByInternal = internalDragOver?.pageNumber === thumb.pageNumber;
            const indicator = isTargetedByInternal ? internalDragOver : isTargetedByExternal ? externalDragOver : null;

            return (
                <div
                  key={pageNode?.pageId ?? thumb.pageNumber}
                  id={`thumbnail-${thumb.pageNumber}`}
                  draggable
                  tabIndex={0}
                  role="button"
                  aria-label={
                    showLogicalLabel
                      ? `Page ${thumb.pageNumber}, logical label ${logicalLabel}`
                      : `Page ${thumb.pageNumber}`
                  }
                  aria-pressed={selected || (selectedPages.length <= 1 && active)}
                  aria-current={active ? 'page' : undefined}
                  // Virtua temporarily disables hit testing on its scroll
                  // contents. Keep live cards drop targets while auto-scrolling.
                  style={{ pointerEvents: 'auto' }}
                  onFocus={(event) => {
                    if (event.currentTarget.matches(':focus-visible')) {
                      const index = filteredThumbs.findIndex(item => item.pageNumber === thumb.pageNumber);
                      if (index >= 0) vlistRef.current?.scrollToIndex(index, { align: 'nearest' });
                    }
                  }}
                  onDragStart={(event) => {
                    if (thumbnailFilter !== 'all') {
                      event.preventDefault();
                      addToast({
                        type: 'info',
                        title: 'Reorder Disabled',
                        message: 'Clear page filter to reorder pages.',
                      });
                      return;
                    }
                    const movingPages =
                      selectedPages.includes(thumb.pageNumber) && selectedPages.length > 1
                        ? selectedPages
                        : [thumb.pageNumber];
                    const owner = captureDocumentMutationOwner();
                    if (!event.dataTransfer || owner.session.workingBytes !== workingBytes || owner.session.pageGraph !== pageGraph) {
                      event.preventDefault();
                      return;
                    }
                    pageDrag.current = { owner, movingPages: [...movingPages] };
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData(PAGE_DRAG_TYPE, 'page');

                    if (movingPages.length > 1 && typeof event.dataTransfer.setDragImage === 'function') {
                      const ghost = document.createElement('div');
                      ghost.setAttribute('data-testid', 'drag-ghost-chip');
                      ghost.className = 'fixed -top-[9999px] -left-[9999px] z-50 flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-600 text-white font-medium text-xs shadow-xl ring-2 ring-white pointer-events-none';
                      ghost.textContent = `Moving ${movingPages.length} pages`;
                      document.body.appendChild(ghost);
                      event.dataTransfer.setDragImage(ghost, 20, 20);
                      requestAnimationFrame(() => {
                        if (document.body.contains(ghost)) {
                          document.body.removeChild(ghost);
                        }
                      });
                    }
                  }}
                  onDragOver={(event) => {
                    const transfer = event.dataTransfer;
                    const position = getDropPosition(event);
                    const mark = (previous: ThumbnailDropTarget | null) =>
                      previous?.pageNumber === thumb.pageNumber && previous.position === position
                        ? previous
                        : { pageNumber: thumb.pageNumber, position };

                    if (transfer.types.includes('Files')) {
                      event.preventDefault();
                      setExternalDragOver(mark);
                      return;
                    }

                    const drag = pageDrag.current;
                    if (!drag || !transfer.types.includes(PAGE_DRAG_TYPE)) return;
                    if (thumbnailFilter !== 'all' || !isDocumentMutationOwnerCurrent(drag.owner)
                        || drag.owner.session.pageGraph !== pageGraph || drag.movingPages.includes(thumb.pageNumber)) {
                      setInternalDragOver(null);
                      return;
                    }
                    event.preventDefault();
                    transfer.dropEffect = 'move';
                    setInternalDragOver(mark);
                  }}
                  onDragLeave={(event) => {
                    const relatedTarget = event.relatedTarget as Node | null;
                    if (!event.currentTarget.contains(relatedTarget)) {
                      const clearTarget = (previous: ThumbnailDropTarget | null) =>
                        previous?.pageNumber === thumb.pageNumber ? null : previous;
                      setExternalDragOver(clearTarget);
                      setInternalDragOver(clearTarget);
                    }
                  }}
                  onDrop={(event) => {
                    const position = getDropPosition(event);
                    const transfer = event.dataTransfer;
                    if (transfer.types.includes('Files')) {
                      event.preventDefault();
                      const files = transfer.files;
                      clearDrag();
                      if (files?.length) {
                        void handleExternalFileDrop(files, thumb.pageNumber, position);
                      }
                      return;
                    }
                    if (pageDrag.current && transfer.types.includes(PAGE_DRAG_TYPE)) {
                      event.preventDefault();
                      void handleDrop(thumb.pageNumber, position);
                    }
                  }}
                  onDragEnd={clearDrag}
                  onClick={(event) => applySelection(event, thumb.pageNumber)}
                  onKeyDown={(event) => handleKeyDown(event, thumb.pageNumber)}
                  onContextMenu={(event) => handleContextMenu(event, thumb.pageNumber)}
                  className={`group relative rounded-lg p-2 mb-3 cursor-pointer transition-all focus:outline-none focus:bg-slate-100 dark:focus:bg-slate-800 ${
                    reviewHeat === 'rejected'
                      ? 'border-l-4 border-l-rose-500'
                      : reviewHeat === 'open'
                      ? 'border-l-4 border-l-amber-500'
                      : 'border-l-4 border-l-transparent'
                  } ${
                    isTargetedByInternal
                      ? 'bg-blue-50 dark:bg-blue-900/20'
                      : isTargetedByExternal
                      ? 'bg-blue-50/70 dark:bg-blue-900/10 ring-1 ring-blue-400'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  }`}
                >
                {indicator && (
                  <div
                    data-testid="drop-indicator-line"
                    data-drop-position={indicator.position}
                    aria-hidden="true"
                    className={`pointer-events-none absolute z-10 left-0 right-0 h-1.5 rounded-full bg-blue-600 shadow-sm dark:bg-blue-500 ${indicator.position === 'before' ? 'top-0' : 'bottom-0'}`}
                  />
                )}
                {reviewHeat && (
                  <div
                    data-testid="review-heat-strip"
                    className={`absolute left-0 top-0 bottom-0 w-1 rounded-l ${
                      reviewHeat === 'rejected' ? 'bg-rose-500' : 'bg-amber-500'
                    }`}
                    title={
                      reviewHeat === 'rejected'
                        ? 'Page contains rejected review'
                        : 'Page contains open review'
                    }
                  />
                )}
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <GripVertical className="w-4 h-4 text-slate-300 dark:text-slate-600 group-hover:text-slate-400 shrink-0" />
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                      Page {thumb.pageNumber}
                    </span>
                    {showLogicalLabel && (
                      <span
                        className="max-w-24 truncate font-mono text-[10px] text-slate-500 dark:text-slate-400"
                        title={`Logical label: ${logicalLabel}`}
                      >
                        · {logicalLabel}
                      </span>
                    )}
                    {dimensionsText && (
                      <span
                        data-testid="page-dimension-badge"
                        className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-mono"
                      >
                        {dimensionsText}
                      </span>
                    )}
                    {rotation !== 0 && (
                      <span
                        data-testid="page-rotation-badge"
                        className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 font-mono font-medium"
                      >
                        {rotation}°
                      </span>
                    )}
                  </div>
                  {selected ? (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-200 shrink-0">
                      Selected
                    </span>
                  ) : active ? (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200 shrink-0">
                      Current
                    </span>
                  ) : null}
                </div>

                <div className="flex flex-wrap gap-1 mb-2 text-[10px] pl-6">
                  {annotationCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                      Ann {annotationCount}
                    </span>
                  )}
                  {unresolvedCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300">
                      Open {unresolvedCount}
                    </span>
                  )}
                  {rejectedCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-300">
                      Rejected {rejectedCount}
                    </span>
                  )}
                  {searchHitCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300">
                      Hits {searchHitCount}
                    </span>
                  )}
                </div>

                {/* Thumbnail image + annotation overlay */}
                <div
                  className={`relative bg-white dark:bg-slate-950 overflow-hidden mx-auto transition-shadow ${
                    selected
                      ? 'border-2 border-blue-600 dark:border-blue-500 ring-4 ring-blue-500/20 shadow-md rounded-md'
                      : active
                      ? 'border-2 border-slate-400 dark:border-slate-500 ring-4 ring-slate-400/20 shadow-sm rounded-md'
                      : 'border border-slate-200 dark:border-slate-800 shadow-sm rounded'
                  }`}
                  style={{ height: thumbHeight, width: calculatedWidth }}
                >
                  <ThumbnailImage
                    doc={pdfDoc}
                    documentKey={documentKey || 'default'}
                    pageNumber={thumb.pageNumber}
                    currentPage={viewState.currentPage}
                    pageRevision={(pageRevisions[thumb.pageNumber] ?? 0) + globalRevision}
                  />
                  {/* Rich multi-primitive annotation and writer overlay */}
                  <ThumbnailPageOverlay
                    pageNumber={thumb.pageNumber}
                    pageWidth={thumb.pageWidth}
                    pageHeight={thumb.pageHeight}
                    doc={pdfDoc}
                    rotation={rotation}
                    previewWidth={calculatedWidth - (selected || active ? 4 : 2)}
                    previewHeight={thumbHeight - (selected || active ? 4 : 2)}
                    annotations={previewAnnotations}
                    writerElements={writerElements}
                  />
                </div>
              </div>
          );
        }}
      </VList>
      )}

      <div
        data-testid="thumbnail-bottom-dropzone"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            if (externalDragOver?.pageNumber !== thumbs.length || externalDragOver?.position !== 'after') {
              setExternalDragOver({ pageNumber: thumbs.length, position: 'after' });
            }
          }
        }}
        onDragLeave={(event) => {
          const relatedTarget = event.relatedTarget as Node | null;
          if (!event.currentTarget.contains(relatedTarget)) {
            if (externalDragOver?.pageNumber === thumbs.length) {
              setExternalDragOver(null);
            }
          }
        }}
        onDrop={(event) => {
          event.preventDefault();
          if (event.dataTransfer.types.includes('Files')) {
            setExternalDragOver(null);
            if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
              void handleExternalFileDrop(event.dataTransfer.files, thumbs.length, 'after');
            }
          }
        }}
        className={`mt-2 py-3 px-2 border-2 border-dashed rounded-lg text-center transition-all ${
          externalDragOver?.pageNumber === thumbs.length && externalDragOver?.position === 'after'
            ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400'
            : 'border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 hover:border-slate-300'
        }`}
      >
        <p className="text-[11px] font-medium tracking-tight">
          Drop PDF here to append to document
        </p>
      </div>
    </div>

    {contextMenu && (
      <ThumbnailContextMenu
        x={contextMenu.x}
        y={contextMenu.y}
        page={contextMenu.page}
        selectedPages={selectedPages}
        onClose={() => setContextMenu(null)}
        onOpenMacros={() => {
          setContextMenu(null);
          setSidebarTab('macros');
        }}
        onOpenOcr={() => {
          setContextMenu(null);
          setSidebarTab('ocr');
        }}
      />
    )}

    {stagedInsert && (
      <InsertPdfDialog
        isOpen={true}
        donorFileName={stagedInsert.donor.fileName}
        donorPageCount={stagedInsert.donor.pageCount}
        currentPage={stagedInsert.targetPage}
        totalDocumentPages={thumbs.length}
        initialPlacement={stagedInsert.initialPlacement}
        onClose={handleCloseInsertDialog}
        onConfirm={(config) => {
          void executeInsertPdf(config);
        }}
      />
    )}
      </div>
    </div>
  );
};

export default ThumbnailSidebar;
