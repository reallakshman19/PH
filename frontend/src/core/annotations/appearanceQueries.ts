import {equalAppearanceValue as equals} from '../appearance-tools/comparison';
import {prepareIndependentObjectChanges} from '../cad-geometry/objectOperations';
import type { PdfAnnotation } from './types';
import { APPEARANCE_FIELDS, type AppearanceField } from './appearanceCapabilities';
import { isAnnotationType } from './annotationTypes';
import { buildSnapshotPatch, captureAppearance, prepareAppearanceData, type AppearanceSnapshot, type AppearanceUpdate } from './appearance';

export type AppearanceScope = { kind: 'selection'; ids: readonly string[] } | { kind: 'page'; page: number } | { kind: 'range'; from: number; to: number } | { kind: 'document' } | { kind: 'pages'; pages: readonly number[] };
export interface AppearanceCriteria { fields: readonly AppearanceField[]; sameType: boolean }

export function annotationsInScope(items: readonly PdfAnnotation[], scope: AppearanceScope): PdfAnnotation[] {
  if (scope.kind === 'document') return [...items];
  if (scope.kind === 'selection') {
    const ids = new Set(scope.ids);
    return items.filter(a => ids.has(a.id));
  }
  if (scope.kind === 'pages') { const pages = new Set(scope.pages); return items.filter(a => pages.has(a.pageNumber)); }
  if (scope.kind === 'page') return items.filter(a => a.pageNumber === scope.page);
  return items.filter(a => a.pageNumber >= Math.min(scope.from, scope.to) && a.pageNumber <= Math.max(scope.from, scope.to));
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
  return planAppearanceTransferWithRecovery(source,targets,fields).changes;
}

export function planAppearanceTransferWithRecovery(source:AppearanceSnapshot,targets:readonly PdfAnnotation[],fields?:readonly AppearanceField[]){
  return prepareIndependentObjectChanges(targets,target=>target.id,(target):AppearanceUpdate|undefined=>{
    const patch=buildSnapshotPatch(source,target,fields);
    return prepareAppearanceData(target,patch)?{id:target.id,patch}:undefined;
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
    return Number.isFinite(n) && n >= 0 && (field !== 'opacity' || n <= 1) && (field !== 'fontSize' || (n >= 6 && n <= 144)) ? n : undefined;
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


export interface AppearanceReplacementRule {
  field: AppearanceField;
  find: string;
  replace: string;
  type?: PdfAnnotation['type'];
}

/** JSON recipes and interactive rules share validation. Rules refer to original
 * values, not the result of another rule; first matching rule per field wins. */
export function readAppearanceRule(input: unknown): AppearanceReplacementRule | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const r = input as Record<string, unknown>;
  if (!APPEARANCE_FIELDS.includes(r.field as AppearanceField) || typeof r.find !== 'string' || typeof r.replace !== 'string') return;
  const field = r.field as AppearanceField;
  if (parseReplacement(field, r.find) === undefined || parseReplacement(field, r.replace) === undefined) return;
  if (r.type !== undefined && (typeof r.type !== 'string' || !isAnnotationType(r.type))) return;
  return { field, find: r.find, replace: r.replace, ...(r.type !== undefined && { type: r.type as PdfAnnotation['type'] }) };
}

export function planPropertyReplacements(items: readonly PdfAnnotation[], scope: AppearanceScope, rules: readonly AppearanceReplacementRule[]): AppearanceUpdate[] {
  const compiled = rules.flatMap(input => {
    const rule = readAppearanceRule(input);
    return rule ? [{ ...rule, before: parseReplacement(rule.field, rule.find), after: parseReplacement(rule.field, rule.replace) }] : [];
  });
  return annotationsInScope(items, scope).flatMap(target => {
    if (target.data.locked || target.data.nativeIdentityAmbiguous || !compiled.length) return [];
    const snapshot = captureAppearance(target);
    const patch: AppearanceUpdate['patch'] = {};
    for (const r of compiled) {
      if (Object.hasOwn(patch, r.field) || (r.type && r.type !== target.type)
        || !equals(snapshot.properties[r.field], r.before) || equals(r.before, r.after)) continue;
      Object.assign(patch, buildSnapshotPatch({ type: target.type, properties: { [r.field]: r.after } }, target, [r.field]));
    }
    return prepareAppearanceData(target, patch) ? [{ id: target.id, patch }] : [];
  });
}

export function summarizeAppearance(items: readonly PdfAnnotation[]) {
  const values = new Map<AppearanceField, { value: unknown; mixed: boolean; count: number }>();
  for (const item of items) {
    for (const [key, value] of Object.entries(captureAppearance(item).properties)) {
      const field = key as AppearanceField;
      const previous = values.get(field);
      if (previous) { previous.mixed ||= !equals(previous.value, value); previous.count++; }
      else values.set(field, { value, mixed: false, count: 1 });
    }
  }
  return values;
}

/** The selection, not its active object, determines available fields.
 * Separate semantic roles sharing one stored field (e.g. note and fill).
 * Native appearance restrictions are resolved by the existing preparation path. */
export function summarizeBulkAppearance(items: readonly PdfAnnotation[]) {
  const fields = new Map<string, { key: string; field: AppearanceField; label: string; ids: string[]; value: unknown; mixed: boolean }>();
  for (const item of items) {
    const snapshot = captureAppearance(item).properties;
    for (const [key, value] of Object.entries(snapshot)) {
      const field = key as AppearanceField;
      const role = field === 'backgroundColor'
        ? item.type === 'highlight' ? 'Highlight colour'
          : item.type === 'comment' || item.type === 'sticky-note' ? 'Note colour' : 'Fill colour'
        : field === 'borderColor' ? 'Stroke colour'
        : field === 'borderWidth' ? 'Line width'
        : field === 'opacity' ? 'Opacity'
        : field === 'borderStyle' ? 'Line style'
        : field === 'textColor' ? 'Text colour'
        : field === 'fontSize' ? 'Font size'
        : field === 'fontFamily' ? 'Font'
        : field === 'fontWeight' ? 'Font weight'
        : field === 'fontStyle' ? 'Font style'
        : field === 'textAlign' ? 'Text alignment'
        : field === 'lineStartCap' ? 'Start cap'
        : field === 'lineEndCap' ? 'End cap'
        : field === 'arrowHead' ? 'Arrowhead' : field;
      const id = field + ':' + role;
      const existing = fields.get(id);
      if (existing) {
        existing.ids.push(item.id);
        existing.mixed ||= !equals(existing.value, value);
      } else fields.set(id, { key: id, field, label: role, ids: [item.id], value, mixed: false });
    }
  }
  return [...fields.values()].sort((a,b) => b.ids.length-a.ids.length || a.label.localeCompare(b.label));
}
