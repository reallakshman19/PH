import { calloutAttachmentForBody, primaryCalloutLeader } from './callout-geometry';
import { FREE_TEXT_FONTS, type FreeTextFace, MIN_FREE_TEXT_FONT_SIZE, MAX_FREE_TEXT_FONT_SIZE } from './freeTextTypography';
import type { PdfAnnotation, Point2D, Rect } from './types';
import { getPageViewportSize } from '@/core/pages/pageGraph';
import type { PageNode } from '@/core/pages/types';

type Callout = PdfAnnotation & { type: 'callout' };
export type CalloutCopyStyle = { face: FreeTextFace; size: number };

export function isImportedCallout(annotation: PdfAnnotation): annotation is Callout {
  return annotation.type === 'callout' && Boolean(annotation.data.nativeSourceRef)
    && (annotation.data.nativeAppearanceImported === true || annotation.data.nativeInterop?.richText === true
      || !annotation.data.nativeAppearanceRef);
}

/** Rebuild only the supported model. Never copy a source identity, appearance or review graph. */
export function planEditableCalloutCopy(
  source: Callout,
  page: PageNode,
  style: CalloutCopyStyle,
): { copy: Callout; bounds: Rect } | { reason: string } {
  if (!isImportedCallout(source) || (source.pageId && source.pageId !== page.pageId)
    || source.pageNumber !== page.currentIndex + 1 || source.data.nativeIdentityAmbiguous) {
    return { reason: 'This callout does not have an unambiguous source on the current page.' };
  }
  if (!Number.isFinite(style.size) || style.size < MIN_FREE_TEXT_FONT_SIZE || style.size > MAX_FREE_TEXT_FONT_SIZE) {
    return { reason: 'Enter a font size from 6 to 144 pt.' };
  }
  const leader = primaryCalloutLeader(source.data);
  const text = source.data.text;
  if (!leader || (source.data.leaders?.length ?? 0) > 1 || !text?.trim()) {
    return { reason: 'This first version needs readable text and one leader.' };
  }
  // The portable fonts use WinAnsi. Do not silently substitute unsupported glyphs.
  if (!/^[\x20-\x7e\xa0-\xff€ŒœŠšŸŽžƒˆ˜‘’“”‚„†‡•–—…‰‹›™\r\n]*$/u.test(text)) {
    return { reason: 'The portable fonts cannot preserve all characters in this callout.' };
  }
  const { rect } = source;
  const points = [leader.anchor, ...(leader.knee ? [leader.knee] : [])];
  if (![rect.x, rect.y, rect.width, rect.height, ...points.flatMap(({ x, y }) => [x, y])].every(Number.isFinite)
    || rect.width < 8 || rect.height < 8) {
    return { reason: 'This callout does not have valid text box and leader geometry.' };
  }
  const clearance = Math.max(12, (source.data.borderWidth ?? 1) / 2 + 10);
  const left = Math.min(rect.x, ...points.map((p) => p.x)) - clearance;
  const top = Math.min(rect.y, ...points.map((p) => p.y)) - clearance;
  const right = Math.max(rect.x + rect.width, ...points.map((p) => p.x)) + clearance;
  const bottom = Math.max(rect.y + rect.height, ...points.map((p) => p.y)) + clearance;
  const { width, height } = getPageViewportSize(page);
  const placements = [[right - left, 0], [0, bottom - top], [left - right, 0], [0, top - bottom]];
  const placement = placements.find(([dx, dy]) =>
    left + dx >= 0 && top + dy >= 0 && right + dx <= width && bottom + dy <= height);
  if (!placement) return { reason: 'There is not enough room beside this callout for a separate copy.' };
  const [dx, dy] = placement;
  const move = ({ x, y }: Point2D): Point2D => ({ x: x + dx, y: y + dy });
  const { data } = source;
  const attachment = calloutAttachmentForBody(data, rect);
  // A native endpoint very close to an edge is snapped only to that edge.
  // A custom or interior endpoint is not representable as a portable edge.
  let calloutAttachmentUV: Point2D | undefined;
  if (attachment && [attachment.x, attachment.y].every(Number.isFinite)) {
    const x = (attachment.x - rect.x) / rect.width;
    const y = (attachment.y - rect.y) / rect.height;
    if (x >= -0.01 && x <= 1.01 && y >= -0.01 && y <= 1.01) {
      const candidates = [
        { d: Math.abs(x), x: 0, y }, { d: Math.abs(x - 1), x: 1, y },
        { d: Math.abs(y), x, y: 0 }, { d: Math.abs(y - 1), x, y: 1 },
      ].sort((a, b) => a.d - b.d);
      const edge = candidates[0];
      if (edge.d <= 0.01) calloutAttachmentUV = {
        x: Math.min(1, Math.max(0, edge.x)), y: Math.min(1, Math.max(0, edge.y)),
      };
    }
  }
  return {
    bounds: { x: left + dx, y: top + dy, width: right - left, height: bottom - top },
    copy: {
      // The planner is pure; only the user's commit allocates a real ID.
      id: 'editable-callout-preview',
      type: 'callout',
      pageNumber: source.pageNumber,
      pageId: page.pageId,
      rect: { ...rect, ...move(rect) },
      createdAt: 0,
      updatedAt: 0,
      data: {
        text,
        anchor: move(leader.anchor),
        ...(leader.knee && { knee: move(leader.knee) }),
        leaderStyle: leader.knee ? 'elbow' : 'straight',
        arrowHead: leader.arrowHead ?? 'open',
        shelfStyle: 'none',
        ...(calloutAttachmentUV && { calloutAttachmentUV }),
        textColor: data.textColor ?? '#111827',
        backgroundColor: data.backgroundColor ?? 'transparent',
        borderColor: data.borderColor ?? '#475569',
        borderWidth: data.borderWidth ?? 1,
        opacity: data.opacity ?? 1,
        fontFamily: FREE_TEXT_FONTS[style.face].css,
        fontSize: style.size,
        fontWeight: data.fontWeight,
        fontStyle: data.fontStyle,
        textAlign: data.textAlign,
        autoSize: true,
        nativeOrientationAdjustment: (360 - page.rotation) % 360,
      },
    },
  };
}
