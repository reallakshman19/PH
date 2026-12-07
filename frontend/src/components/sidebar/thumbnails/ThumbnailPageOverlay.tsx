import React from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { NativeAppearanceNode } from '@/components/annotations/NativeAppearanceNode';
import { primaryCalloutLeader, resolveCalloutLeaderKnee } from '@/core/annotations/callout-geometry';
import { annotationRegistry } from '@/core/annotations/registry';
import type { PdfAnnotation } from '@/core/annotations/types';
import {
  isNativeAppearancePreviewCandidate,
  useNativeAppearancePreviews,
} from '@/core/renderer/useNativeStampAppearances';
import type { WriterElementV2 } from '@/core/writer-v2/types';

interface ThumbnailPageOverlayProps {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  annotations: PdfAnnotation[];
  writerElements: WriterElementV2[];
  doc?: PDFDocumentProxy | null;
  rotation?: number;
  previewWidth?: number;
  previewHeight?: number;
}

const noop = () => undefined;
type NativePreviews = ReturnType<typeof useNativeAppearancePreviews>;

function PageAnnotations({ annotations, rotation, previews }: {
  annotations: PdfAnnotation[];
  rotation: number;
  previews?: NativePreviews;
}) {
  return annotations.map((annotation) => {
    if (!annotationRegistry.has(annotation.type)) return null;
    const edited = previews?.editedImages?.[annotation.id];
    const ref = annotation.data.nativeAppearanceRef;
    const appearance = edited ?? (ref && !annotation.data.nativeCopySource?.assetId
      ? previews?.images[ref] : undefined);
    const Component = isNativeAppearancePreviewCandidate(annotation)
      && (annotation.data.nativeAppearanceDirty !== true || Boolean(edited))
      ? NativeAppearanceNode : annotationRegistry.get(annotation.type);
    const leader = annotation.type === 'callout' ? primaryCalloutLeader(annotation.data) : undefined;
    const calloutProps = annotation.type === 'callout' ? {
      anchorPoint: leader?.anchor ?? null,
      kneePoint: resolveCalloutLeaderKnee(leader, annotation.rect),
    } : {};
    return (
      <div key={annotation.id} className="absolute inset-0" data-thumbnail-annotation={annotation.type}
        style={{ zIndex: annotation.data.zIndex ?? 0 }}>
        <Component
          annotation={edited ? { ...annotation, data: { ...annotation.data, opacity: 1 } } : annotation}
          rect={annotation.rect}
          scale={1}
          pageRotation={rotation}
          isSelected={false}
          previewOnly
          nativeAppearanceUrl={appearance}
          nativeAppearanceState={ref && !appearance ? (previews?.state === 'loading' ? 'loading' : 'unavailable') : undefined}
          onSelect={noop}
          onTransformStart={noop}
          {...calloutProps}
        />
      </div>
    );
  });
}

function NativePageAnnotations({ doc, annotations, rotation }: {
  doc: PDFDocumentProxy;
  annotations: PdfAnnotation[];
  rotation: number;
}) {
  const previews = useNativeAppearancePreviews(doc, annotations);
  return <PageAnnotations annotations={annotations} rotation={rotation} previews={previews} />;
}

/** The PDF bitmap is annotation-free. Use the real annotation nodes over it,
 *  in the same displayed page coordinates, without any editor interactions.
 */
export const ThumbnailPageOverlay: React.FC<ThumbnailPageOverlayProps> = ({
  pageNumber, pageWidth, pageHeight, annotations, writerElements, doc, rotation = 0,
  previewWidth = pageWidth, previewHeight = pageHeight,
}) => {
  const pageAnnotations = React.useMemo(() => annotations.filter((a) => a.pageNumber === pageNumber),
    [annotations, pageNumber]);
  const pageWriterElements = writerElements.filter((el) => el.pageIndex === pageNumber - 1 && !el.hidden);
  const hasAnnotations = pageAnnotations.length > 0;

  if (pageWidth <= 0 || pageHeight <= 0 || (!hasAnnotations && pageWriterElements.length === 0)) return null;
  const scale = Math.min(previewWidth / pageWidth, previewHeight / pageHeight);
  return (
    <div data-testid={`thumbnail-overlay-page-${pageNumber}`}
      className="absolute inset-0 pointer-events-none overflow-hidden" aria-hidden="true" inert>
      {hasAnnotations && scale > 0 && (
        <div className="absolute top-0" style={{
          width: pageWidth, height: pageHeight,
          left: (previewWidth - pageWidth * scale) / 2,
          transform: `scale(${scale})`, transformOrigin: 'top left',
        }}>
          {doc ? <NativePageAnnotations doc={doc} annotations={pageAnnotations} rotation={rotation} />
            : <PageAnnotations annotations={pageAnnotations} rotation={rotation} />}
        </div>
      )}
      {pageWriterElements.length > 0 && (
        <svg className="absolute inset-0 w-full h-full" viewBox={`0 0 ${pageWidth} ${pageHeight}`}
          preserveAspectRatio="xMidYMin meet">
          {pageWriterElements.map((el) => {
            const isTable = el.type === 'tableBox';
            const stroke = isTable ? 'rgba(168, 85, 247, 0.8)' : 'rgba(59, 130, 246, 0.8)';
            const fill = isTable ? 'rgba(168, 85, 247, 0.15)' : 'rgba(59, 130, 246, 0.15)';
            return (
              <g key={el.id}>
                <rect {...el.rect} fill={fill} stroke={stroke} strokeWidth={1} rx={1.5} />
                {el.callout?.anchorPoint && (
                  <line x1={el.callout.anchorPoint.x} y1={el.callout.anchorPoint.y}
                    x2={el.rect.x} y2={el.rect.y + el.rect.height / 2} stroke={stroke} strokeWidth={1} />
                )}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
};
