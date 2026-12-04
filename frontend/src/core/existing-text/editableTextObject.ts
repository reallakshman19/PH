import { resolveIndependentTextShow, type IndependentTextShow } from './independentTextShow';
import type { ExistingTextContentStreamReadResult, ExistingTextSimpleTextOperator } from './provenanceTypes';
import type { ExistingTextSpan } from './types';

/** A source-backed editable object. All layout distances follow the rendered baseline. */
export interface EditableTextObject {
  show: IndependentTextShow;
  baseline: { x: number; y: number; ux: number; uy: number; unitsPerEm: number };
  advancePt: number;
}

export function interpretEditableTextObject(
  content: ExistingTextContentStreamReadResult, span: ExistingTextSpan,
  provenance: ExistingTextSimpleTextOperator,
): EditableTextObject | undefined {
  const resolved = resolveIndependentTextShow(content, span);
  if ('reason' in resolved) return;
  const { show } = resolved;
  const source = show.provenance;
  if (source.streamRef !== provenance.streamRef || source.streamIndex !== provenance.streamIndex ||
      source.operator !== provenance.operator || source.operatorRange.start !== provenance.operatorRange.start ||
      source.operatorRange.end !== provenance.operatorRange.end || source.fontResourceName !== provenance.fontResourceName ||
      source.decodedText !== span.text) return;
  const [a, b, c, d, x, y] = show.renderMatrix;
  const unitsPerEm = Math.hypot(a, b);
  const advancePt = show.placement.advancePt;
  if (![a, b, c, d, x, y].every(Number.isFinite) || unitsPerEm <= 0 || a*d-b*c === 0 ||
      advancePt === null || !Number.isFinite(advancePt) || advancePt <= 0) return;
  return { show, baseline: { x, y, ux: a/unitsPerEm, uy: b/unitsPerEm, unitsPerEm }, advancePt };
}
