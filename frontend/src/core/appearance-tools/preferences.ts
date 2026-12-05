import { create } from 'zustand';
import { isAnnotationType } from '../annotations/annotationTypes';
import type { AnnotationData } from '../annotations/types';
import { APPEARANCE_FIELDS, getTransferableAppearanceFields } from '../annotations/appearanceCapabilities';
import type { AppearanceSnapshot, AppearanceField } from './contracts';
import { isRecord, readStyleValue } from './validation';
import { openAppearancePreferenceDatabase } from './preferenceDatabase';

export interface NamedAppearancePreset { id: string; name: string; snapshot: AppearanceSnapshot }
export interface AppearancePreferences {
  matchFields: AppearanceField[];
  criteria: AppearanceField[];
  sameType: boolean;
  scope: 'page' | 'document' | 'range' | 'selection';
  presets: NamedAppearancePreset[];
}
const appearanceDefaults = (): AppearancePreferences => ({
  matchFields: [...APPEARANCE_FIELDS], criteria: ['borderColor'], sameType: true, scope: 'page', presets: [],
});
export const useAppearancePreferences = create<AppearancePreferences>(appearanceDefaults);

export function sanitizeAppearanceSnapshot(input: unknown): AppearanceSnapshot | undefined {
  if (!isRecord(input) || typeof input.type !== 'string' || !isAnnotationType(input.type) || !isRecord(input.properties)) return;
  const type = input.type;
  const properties: AnnotationData = {};
  for (const field of getTransferableAppearanceFields(type)) {
    if (field === 'borderRadius' || field === 'lineHeight') continue;
    const raw = input.properties[field];
    const value = readStyleValue(type, field, raw, true);
    if (value !== undefined) Object.assign(properties, { [field]: value });
  }
  return Object.keys(properties).length ? { type, properties } : undefined;
}

export function readAppearancePreferences(input: unknown): AppearancePreferences {
  const defaults = appearanceDefaults();
  if (!isRecord(input)) return defaults;
  const fields = (value: unknown, fallback: AppearanceField[]) => Array.isArray(value)
    ? [...new Set(value.filter((f): f is AppearanceField => typeof f === 'string' && APPEARANCE_FIELDS.includes(f as AppearanceField)))] : fallback;
  const presets: NamedAppearancePreset[] = [];
  if (Array.isArray(input.presets)) for (const entry of input.presets) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string' || !entry.name.trim()
      || presets.some(p => p.id === entry.id)) continue;
    const snapshot = sanitizeAppearanceSnapshot(entry.snapshot);
    if (snapshot) presets.push({ id: entry.id, name: entry.name.trim().slice(0, 120), snapshot });
  }
  return {
    matchFields: fields(input.matchFields, defaults.matchFields), criteria: fields(input.criteria, defaults.criteria),
    sameType: typeof input.sameType === 'boolean' ? input.sameType : defaults.sameType,
    scope: ['page', 'document', 'range', 'selection'].includes(String(input.scope)) ? input.scope as AppearancePreferences['scope'] : defaults.scope,
    presets,
  };
}

let initialization: Promise<void> | undefined;
let storageAvailable = false;
export function loadAppearancePreferences(): Promise<void> {
  initialization ??= (async () => {
    try {
      const db = await openAppearancePreferenceDatabase();
      useAppearancePreferences.setState(readAppearancePreferences(await db.get('appearance', 'settings')));
      storageAvailable = true;
    } catch { storageAvailable = false; }
  })();
  return initialization;
}

let appearanceWrite = Promise.resolve();
export async function updateAppearancePreferences(patch: Partial<AppearancePreferences>): Promise<void> {
  await loadAppearancePreferences();
  const next = readAppearancePreferences({ ...useAppearancePreferences.getState(), ...patch });
  useAppearancePreferences.setState(next);
  // Serialize writes so an older asynchronous save cannot overwrite a newer edit.
  appearanceWrite = appearanceWrite.then(async () => {
    if (!storageAvailable) return;
    try { await (await openAppearancePreferenceDatabase()).put('appearance', next, 'settings'); }
    catch { storageAvailable = false; }
  });
  return appearanceWrite;
}

export async function saveAppearancePreset(name: string, snapshot: AppearanceSnapshot, id = crypto.randomUUID()): Promise<boolean> {
  await loadAppearancePreferences();
  const valid = sanitizeAppearanceSnapshot(snapshot);
  if (!valid || !name.trim()) return false;
  const presets = useAppearancePreferences.getState().presets.filter(p => p.id !== id);
  await updateAppearancePreferences({ presets: [...presets, { id, name: name.trim().slice(0, 120), snapshot: valid }] });
  return true;
}

export async function deleteAppearancePreset(id: string): Promise<void> {
  await loadAppearancePreferences();
  await updateAppearancePreferences({ presets: useAppearancePreferences.getState().presets.filter(p => p.id !== id) });
}

export function exportAppearancePresets(): string {
  return JSON.stringify({ version: 1, presets: useAppearancePreferences.getState().presets }, null, 2);
}

export async function importAppearancePresets(json: string): Promise<{ imported: number; rejected: number }> {
  await loadAppearancePreferences();
  const parsed: unknown = JSON.parse(json);
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.presets)) throw new Error('Unsupported appearance preset file.');
  const accepted = readAppearancePreferences({ presets: parsed.presets }).presets;
  const existing = useAppearancePreferences.getState().presets;
  const additions = accepted.map(p => ({ ...p, id: crypto.randomUUID() }));
  await updateAppearancePreferences({ presets: [...existing, ...additions] });
  return { imported: additions.length, rejected: parsed.presets.length - additions.length };
}

