import { AnnotationMode, OPS } from 'pdfjs-dist';
import { readNativePageResource } from './nativePageRead';
import { inspectNativeImagePaint } from './nativeImageOperators';

export type NativeOperatorPolicy = 'default' | 'no-annotations';
type Operators = { fnArray: readonly number[]; argsArray?: readonly unknown[] };
type PageReader<T extends Operators> = {
  getOperatorList?: (options?: { annotationMode?: number }) => Promise<T>;
};

/** Native paint evidence shares the immutable proxy and exact PDF.js policy.
 * Retain no extra operator list: PDF.js owns its potentially large payload.
 * Consumer abort does not cancel another reader or a PDF.js worker stream. */
export function readNativePageOperators<T extends Operators>(
  page: object & PageReader<T>, policy: NativeOperatorPolicy, signal?: AbortSignal,
): Promise<T> {
  const reader = page.getOperatorList;
  if (!reader) return Promise.reject(new Error('PDF operator evidence unavailable.'));
  return readNativePageResource(page, 'operators:' + policy, () => policy === 'no-annotations'
    ? reader.call(page, { annotationMode: AnnotationMode.DISABLE })
    : reader.call(page), signal);
}

/** A lightweight description of paint evidence; no raster allocation. */
export function nativePageImagePaint(operators: readonly number[]) {
  return inspectNativeImagePaint(operators, OPS as unknown as Record<string, number>);
}
