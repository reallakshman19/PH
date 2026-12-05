import type { PdfAnnotation } from './types';
import type { AppearanceField } from './appearanceCapabilities';
import { buildSnapshotPatch, captureAppearance, prepareAppearanceData, type AppearanceSnapshot, type AppearanceUpdate } from './appearance';

export type AppearanceScope = { kind: 'selection'; ids: readonly string[] } | { kind: 'page'; page: number } | { kind: 'range'; from: number; to: number } | { kind: 'document' };
export interface AppearanceCriteria { fields: readonly AppearanceField[]; sameType: boolean }

export function annotationsInScope(items: readonly PdfAnnotation[], scope: AppearanceScope): PdfAnnotation[] {
  if (scope.kind === 'document') return [...items];
  if (scope.kind === 'selection') {
    const ids = new Set(scope.ids);
    return items.filter(a => ids.has(a.id));
  }
  if (scope.kind === 'page') return items.filter(a => a.pageNumber === scope.page);
  return items.filter(a => a.pageNumber >= Math.min(scope.from, scope.to) && a.pageNumber <= Math.max(scope.from, scope.to));
}

function equals(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string' && /^#[0-9a-f]+$/i.test(a) && /^#[0-9a-f]+$/i.test(b)) return a.toLowerCase() === b.toLowerCase();
  return Object.is(a, b);
}

export function matchesAppearance(source: AppearanceSnapshot, target: PdfAnnotation, criteria: AppearanceCriteria): boolean {
  if (criteria.sameType && source.type !== target.type) return false;
  if (criteria.fields.length === 0) return criteria.sameType;
  const transferable = buildSnapshotPatch(source, target, criteria.fields);
  const actual = captureAppearance(target).properties;
  return criteria.fields.every(field => transferable[field] !== undefined && actual[field] !== undefined && equals(transferable[field], actual[field]));
}

export function findSimilar(items: readonly PdfAnnotation[], scope: AppearanceScope, source: AppearanceSnapshot, criteria: AppearanceCriteria): PdfAnnotation[] {
  return annotationsInScope(items, scope).filter(a => matchesAppearance(source, a, criteria));
}

export function planAppearanceTransfer(source: AppearanceSnapshot, targets: readonly PdfAnnotation[], fields?: readonly AppearanceField[]): AppearanceUpdate[] {
  return targets.flatMap(target => {
    const patch = buildSnapshotPatch(source, target, fields);
    return prepareAppearanceData(target, patch) ? [{ id: target.id, patch }] : [];
  });
}

// Validate replacement values at the command boundary, not in a separate property database.
export function parseReplacement(field: AppearanceField, text: string): string | number | boolean | undefined {
  const value = text.trim();
  if (field === 'backgroundColor' || field === 'borderColor' || field === 'textColor') {
    return /^#[0-9a-f]{6}$/i.test(value) || (field === 'backgroundColor' && value === 'transparent') ? value.toLowerCase() : undefined;
  }
  if (field === 'borderWidth' || field === 'fontSize' || field === 'opacity' || field === 'borderRadius' || field === 'lineHeight') {
    if (!value) return;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 && (field !== 'opacity' || n <= 1) && (field !== 'fontSize' || n > 0) ? n : undefined;
  }
  const choices: Partial<Record<AppearanceField, readonly string[]>> = {
    borderStyle: ['solid', 'dashed', 'dotted', 'none'],
    fontWeight: ['normal', 'bold'], fontStyle: ['normal', 'italic'],
    textAlign: ['left', 'center', 'right'],
    lineStartCap: ['none', 'arrow', 'circle', 'square'],
    lineEndCap: ['none', 'arrow', 'circle', 'square'],
    arrowHead: ['open', 'filled', 'circle', 'square', 'slash', 'diamond', 'none'],
  };
  if (field === 'fontFamily') return value || undefined;
  return choices[field]?.includes(value) ? value : undefined;
}

export function planPropertyReplacement(items: readonly PdfAnnotation[], scope: AppearanceScope, source: AppearanceSnapshot, field: AppearanceField, replacement: string, sameType: boolean): AppearanceUpdate[] {
  const value = parseReplacement(field, replacement);
  if (value === undefined || equals(value, source.properties[field])) return [];
  const targets = findSimilar(items, scope, source, { fields: [field], sameType });
  return planAppearanceTransfer({ type: source.type, properties: { [field]: value } }, targets, [field]);
}
