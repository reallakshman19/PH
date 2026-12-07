import { createMarkupSpace, pdfPointToView, viewPointToPdf, viewRectToPdfRect } from '@/core/pdf-annotations/markupGeometry';
import type { PageCropChange } from './pdfMarginCropping';

export interface ResizeBox { x: number; y: number; width: number; height: number }
export interface ResizeSize { width: number; height: number }
export type ResizeAlignment = 'center' | 'top-left';

export interface ResizeAtOriginalScalePlan extends PageCropChange {
  /** The source viewport exceeds the new paper on at least one axis. */
  clipsVisibleArea: boolean;
  /** Source viewer may own its own PDF measurement scale. */
  nativeMeasurements?: boolean;
  /** Previous clipping remains important when the replacement extends beyond it. */
  exposesOutsidePreviousBoundary: boolean;
}

/** Physical points in, unchanged default user-space geometry out.
 * Shifting the sheet boxes rather than translating the content preserves links,
 * widget coordinates, appearance streams, and native drawing lengths.
 */
export function planResizeAtOriginalScale(input: {
  pageIndex: number;
  visible: ResizeBox;
  rotation: number;
  userUnit: number;
  target: ResizeSize;
  orientation: 'preserve' | 'portrait' | 'landscape' | 'preset';
  alignment: ResizeAlignment;
}): ResizeAtOriginalScalePlan {
  const { pageIndex, visible: previous, rotation, userUnit, orientation, alignment } = input;
  let { width, height } = input.target;
  if (![width, height, userUnit].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error('Paper dimensions must be finite, positive values.');
  }
  const before = createMarkupSpace(previous, rotation);
  const sideways = before.rotation % 180 !== 0;
  const oldWidth = (sideways ? previous.height : previous.width) * userUnit;
  const oldHeight = (sideways ? previous.width : previous.height) * userUnit;
  const desiredLandscape = orientation === 'preserve' ? oldWidth > oldHeight : orientation === 'landscape';
  if (orientation !== 'preset' && (width > height) !== desiredLandscape) [width, height] = [height, width];
  const offsetX = alignment === 'center' ? (oldWidth - width) / 2 : 0;
  const offsetY = alignment === 'center' ? (oldHeight - height) / 2 : 0;
  const [x, y, right, top] = viewRectToPdfRect({
    x: offsetX / userUnit, y: offsetY / userUnit, width: width / userUnit, height: height / userUnit,
  }, before);
  const next = { x, y, width: right - x, height: top - y };
  const oldOrigin = viewPointToPdf(0, 0, before);
  const shift = pdfPointToView(oldOrigin.x, oldOrigin.y, createMarkupSpace(next, rotation));
  return {
    pageIndex, previous, next, userUnit, rotation: before.rotation, shift: { x: shift.x * userUnit, y: shift.y * userUnit },
    displayWidth: width, displayHeight: height,
    clipsVisibleArea: width < oldWidth - 0.001 || height < oldHeight - 0.001,
    exposesOutsidePreviousBoundary: width > oldWidth + 0.001 || height > oldHeight + 0.001,
  };
}
