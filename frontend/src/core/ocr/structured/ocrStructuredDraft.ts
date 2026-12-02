import type { FieldEvidence } from './ocrFieldEvidence';
import type { DraftRect } from './ocrStructuredGeometry';

export type StructureKind = 'table' | 'questions';
export interface StructuredField { box: DraftRect; text?: string; confidence?: number; evidence?: FieldEvidence }
export interface StructuredQuestion {
  number: number;
  anchor: DraftRect;
  options?: (StructuredField & { label: 'a' | 'b' | 'c' | 'd'; labelBox: DraftRect })[];
}
export type StructuredDraft = {
  width: number; height: number;
} & ({ kind: 'table'; rows: StructuredField[][] } | { kind: 'questions'; questions: StructuredQuestion[] });

export interface DividedTableSection {
  source: DraftRect;
  rows: StructuredField[][] | null;
}

export type DividedTableDraft = {
  status: 'unsafe-divider';
} | {
  status: 'sections';
  width: number;
  height: number;
  sections: [DividedTableSection, DividedTableSection];
};
