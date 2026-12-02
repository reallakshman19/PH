import React from 'react';
import type { NumericReview } from '@/core/ocr/numeric/numericRead';

export interface NumericCapture {
  bytes: Uint8Array;
  review?: NumericReview;
}

export function OcrNumericReviewPreview({ capture }: { capture: NumericCapture }) {
  const image = React.useRef<HTMLImageElement>(null);
  React.useEffect(() => {
    const node = image.current;
    if (!node || typeof URL.createObjectURL !== 'function') return;
    const url = URL.createObjectURL(new Blob([capture.bytes.slice().buffer], { type: 'image/png' }));
    node.src = url;
    return () => {
      node.removeAttribute('src');
      URL.revokeObjectURL(url);
    };
  }, [capture.bytes]);
  const { review } = capture;
  return (
    <section aria-label="Numeric OCR review" data-testid="ocr-numeric-review"
      className="mb-2 space-y-2 rounded border border-slate-300 p-2 text-xs dark:border-slate-700">
      <p className="font-semibold">Compare with the source</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <figure>
          <img ref={image} alt="Original number crop" className="max-h-32 w-full rounded bg-white object-contain" />
          <figcaption>Original selection</figcaption>
        </figure>
        {review ? (
          <dl className="min-w-0 space-y-1">
            <dt className="font-medium">Tesseract</dt>
            <dd data-testid="ocr-numeric-tesseract" className="break-words">{review.tesseract || 'No reading'}</dd>
            <dt className="font-medium">PaddleOCR second opinion</dt>
            <dd data-testid="ocr-numeric-opinion" className="break-words">
              {review.alternative ?? (review.outcome === 'same' ? 'Same reading. Still unverified.'
                : review.outcome === 'unavailable' ? 'Second engine unavailable.'
                  : 'No stable short number and unit to show.')}
            </dd>
          </dl>
        ) : null}
      </div>
      <p className="text-slate-600 dark:text-slate-300">
        Review only. Check the sign, decimal and unit in the image. Nothing is applied or exported.
      </p>
    </section>
  );
}
