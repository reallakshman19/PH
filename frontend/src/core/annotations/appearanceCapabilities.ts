import type { AnnotationType } from './annotationTypes';
import type { AnnotationData } from './types';

const stroke = ['borderColor', 'borderWidth', 'opacity'] as const;
const box = ['backgroundColor', ...stroke, 'borderStyle'] as const;
const freeText = [
  ...box, 'textColor', 'fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'textAlign', 'autoSize',
] as const;
const line = [...stroke, 'borderStyle', 'lineStartCap', 'lineEndCap'] as const;

// An empty list means the placement can repeat but the appearance is fixed.
// A null entry belongs to a separate workflow without manual annotation placement.
export const toolFields = {
  highlight: ['backgroundColor', 'opacity'],
  underline: ['borderColor', 'opacity'],
  strikeout: ['borderColor', 'opacity'],
  squiggly: stroke,
  comment: ['backgroundColor'],
  'sticky-note': ['backgroundColor'],
  textbox: freeText,
  callout: [...freeText, 'leaderStyle', 'arrowHead'],
  'shape-rect': box,
  'shape-ellipse': box,
  'shape-polygon': box,
  'shape-cloud': ['backgroundColor', ...stroke],
  ink: stroke,
  line,
  arrow: line,
  'perimeter-takeoff': stroke,
  stamp: ['backgroundColor', 'borderColor', 'textColor', 'fontSize', 'opacity'],
  redaction: [],
  'area-takeoff': null,
  'piping-support': null,
  'piping-valve': null,
} as const satisfies Record<AnnotationType, readonly (keyof AnnotationData)[] | null>;

export type StyleField = NonNullable<(typeof toolFields)[AnnotationType]>[number];


// Placement defaults and editable appearance are not the same capability.
// Separate workflows retain their existing placement behavior.
export type AppearanceField = StyleField | 'borderRadius' | 'lineHeight';
const extraEditable: Partial<Record<AnnotationType, readonly AppearanceField[]>> = {
  ink: ['borderStyle'],
  'perimeter-takeoff': ['borderStyle'],
  'area-takeoff': [...box],
  textbox: ['borderRadius', 'lineHeight'],
  callout: ['lineHeight'],
  comment: ['opacity'],
  'sticky-note': ['opacity'],
};

export function getEditableAppearanceFields(type: AnnotationType): readonly AppearanceField[] {
  return [...new Set<AppearanceField>([...(toolFields[type] ?? []), ...(extraEditable[type] ?? [])])];
}

// The legacy Inspector has additional explicit callout geometry and lock controls.
// They must never become transferable appearance fields.
export function getTransferableAppearanceFields(type: AnnotationType): readonly AppearanceField[] {
  return getEditableAppearanceFields(type).filter(field =>
    field !== 'autoSize' && field !== 'leaderStyle' && field !== 'borderRadius'
    && field !== 'lineHeight'
    && !((type === 'textbox' || type === 'callout') && field === 'borderStyle'),
  );
}

/** Common configurable fields for transfer, queries, rules and persistence. */
export const APPEARANCE_FIELDS = [...new Set(Object.keys(toolFields).flatMap(type =>
  getTransferableAppearanceFields(type as AnnotationType)))];
