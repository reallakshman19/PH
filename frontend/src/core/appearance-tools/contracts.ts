// Cross-workspace appearance exchange. Only pure model types; no editor/store dependency.
import type { AnnotationType } from '../annotations/annotationTypes';
import type { AnnotationData } from '../annotations/types';
export type { AppearanceField } from '../annotations/appearanceCapabilities';

export interface AppearanceSnapshot {
  type: AnnotationType;
  properties: AnnotationData;
}
