import { openDB, type DBSchema } from 'idb';
import { create } from 'zustand';
import { validateDefaultStampWording } from '../pdf-annotations/stampTextLayout';
import { isAnnotationType, type AnnotationType } from './annotationTypes';
import { FREE_TEXT_FONTS, freeTextFace, MAX_FREE_TEXT_FONT_SIZE, MIN_FREE_TEXT_FONT_SIZE } from './freeTextTypography';
import type { AnnotationData } from './types';

import { APPEARANCE_FIELDS, getTransferableAppearanceFields, type AppearanceField } from './appearanceCapabilities';
import type { AppearanceSnapshot } from './appearance';
import { toolFields, type StyleField } from './appearanceCapabilities';

interface DefaultProperties {
  properties: AnnotationData;
  stampWording?: string;
}

interface ToolPreference {
  tool: AnnotationType;
  keepSelected?: boolean;
  defaults?: DefaultProperties;
}

type Preferences = Partial<Record<AnnotationType, ToolPreference>>;
type StorageStatus = 'idle' | 'loading' | 'available' | 'session-only';

interface ToolPreferenceDb extends DBSchema {
  tools: { key: AnnotationType; value: ToolPreference };
  appearance: { key: 'settings'; value: AppearancePreferences };
}

export const useAnnotationToolPreferences = create<{ tools: Preferences; storage: StorageStatus }>(() => ({
  tools: {},
  storage: 'idle',
}));

export function supportsAnnotationRepeat(tool: string): tool is AnnotationType {
  return isAnnotationType(tool) && toolFields[tool] !== null;
}

export function getAnnotationDefaultFields(tool: AnnotationType): readonly StyleField[] {
  return toolFields[tool] ?? [];
}

const isNote = (tool: AnnotationType) => tool === 'comment' || tool === 'sticky-note';
const enumValues = {
  borderStyle: ['solid', 'dashed', 'dotted', 'none'],
  fontWeight: ['normal', 'bold'],
  fontStyle: ['normal', 'italic'],
  textAlign: ['left', 'center', 'right'],
  leaderStyle: ['straight', 'elbow'],
  arrowHead: ['open', 'filled', 'circle', 'square', 'slash', 'diamond', 'none'],
  lineStartCap: ['none', 'arrow', 'circle', 'square'],
  lineEndCap: ['none', 'arrow', 'circle', 'square'],
} satisfies Partial<Record<StyleField, string[]>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readStyleValue(tool: AnnotationType, field: StyleField, value: unknown): string | number | boolean | undefined {
  if (field === 'autoSize') return typeof value === 'boolean' ? value : undefined;
  if (field === 'fontSize' || field === 'opacity' || field === 'borderWidth') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    const min = field === 'fontSize' ? (tool === 'stamp' ? 8 : MIN_FREE_TEXT_FONT_SIZE) : 0;
    const max = field === 'opacity' ? 1 : tool === 'stamp' ? 36 : MAX_FREE_TEXT_FONT_SIZE;
    return value >= min && value <= max ? value : undefined;
  }
  if (typeof value !== 'string') return;
  if (field === 'fontFamily') return FREE_TEXT_FONTS[freeTextFace(value)].css;
  if (field === 'backgroundColor' || field === 'borderColor' || field === 'textColor') {
    if (field === 'backgroundColor' && value === 'transparent' && tool !== 'highlight' && !isNote(tool)) return value;
    return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : undefined;
  }
  // The line renderers support the three drawn patterns; they have no hidden stroke mode.
  if (field === 'borderStyle' && value === 'none' && (tool === 'line' || tool === 'arrow')) return;
  return enumValues[field].includes(value) ? value : undefined;
}

export function readAnnotationDefaultProperties(tool: AnnotationType, value: unknown): AnnotationData {
  if (!isRecord(value)) return {};
  const properties: Record<string, string | number | boolean> = {};
  for (const field of getAnnotationDefaultFields(tool)) {
    const candidate = readStyleValue(tool, field, value[field]);
    if (candidate !== undefined) properties[field] = candidate;
  }
  // Symbol and PDF /C color should agree for notes.
  if (isNote(tool) && properties.backgroundColor === undefined) {
    const color = readStyleValue(tool, 'backgroundColor', value.borderColor);
    if (color !== undefined) properties.backgroundColor = color;
  }
  return properties;
}

async function readPreference(value: unknown): Promise<ToolPreference | null> {
  if (!isRecord(value) || typeof value.tool !== 'string' || !supportsAnnotationRepeat(value.tool)) return null;
  const tool = value.tool;
  const preference: ToolPreference = { tool, keepSelected: value.keepSelected === true };
  if (!isRecord(value.defaults)) return preference;
  const properties = readAnnotationDefaultProperties(tool, value.defaults.properties);
  let stampWording: string | undefined;
  if (tool === 'stamp' && typeof value.defaults.stampWording === 'string') {
    try {
      stampWording = await validateDefaultStampWording(value.defaults.stampWording, properties.fontSize);
    } catch {
      // Keep valid appearance fields when an older label is no longer supported.
    }
  }
  if (Object.keys(properties).length || stampWording !== undefined) preference.defaults = { properties, stampWording };
  return preference;
}

let database: ReturnType<typeof openDB<ToolPreferenceDb>> | undefined;
let initialization: Promise<void> | undefined;

export function loadAnnotationToolPreferences(): Promise<void> {
  if (initialization) return initialization;
  useAnnotationToolPreferences.setState({ storage: 'loading' });
  initialization = (async () => {
    try {
      database = openDB<ToolPreferenceDb>('pdf-hub-annotation-tool-preferences', 2, {
        upgrade(db) {
          if (!db.objectStoreNames.contains('tools')) db.createObjectStore('tools', { keyPath: 'tool' });
          if (!db.objectStoreNames.contains('appearance')) db.createObjectStore('appearance');
        },
      });
      const db = await database;
      const records = await Promise.all((await db.getAll('tools')).map(readPreference));
      const tools: Preferences = {};
      for (const record of records) {
        if (record) tools[record.tool] = record;
      }
      useAnnotationToolPreferences.setState({ tools, storage: 'available' });
      useAppearancePreferences.setState(readAppearancePreferences(await db.get('appearance', 'settings')));
    } catch {
      useAnnotationToolPreferences.setState({ storage: 'session-only' });
    }
  })();
  return initialization;
}

async function updatePreference(tool: AnnotationType, patch: Partial<Omit<ToolPreference, 'tool'>>): Promise<void> {
  await loadAnnotationToolPreferences();
  useAnnotationToolPreferences.setState(({ tools }) => ({
    tools: { ...tools, [tool]: { ...tools[tool], ...patch, tool } },
  }));
  if (useAnnotationToolPreferences.getState().storage !== 'available' || !database) return;
  try {
    const tx = (await database).transaction('tools', 'readwrite');
    const saved = await tx.store.get(tool);
    await Promise.all([tx.store.put({ ...saved, ...patch, tool }), tx.done]);
  } catch {
    useAnnotationToolPreferences.setState({ storage: 'session-only' });
  }
}

export function setAnnotationToolKeepSelected(tool: AnnotationType, keepSelected: boolean): Promise<void> {
  if (!supportsAnnotationRepeat(tool)) return Promise.resolve();
  return updatePreference(tool, { keepSelected });
}

export async function saveAnnotationToolDefaults(
  tool: AnnotationType,
  data: AnnotationData,
  includeStampWording: boolean,
): Promise<void> {
  const properties = readAnnotationDefaultProperties(tool, data);
  const stampWording = tool === 'stamp' && includeStampWording
    ? await validateDefaultStampWording(data.text, properties.fontSize)
    : undefined;
  if (Object.keys(properties).length || stampWording !== undefined) {
    await updatePreference(tool, { defaults: { properties, stampWording } });
  }
}

export function resetAnnotationToolDefaults(tool: AnnotationType): Promise<void> {
  return updatePreference(tool, { defaults: undefined });
}

/** Used only when placing a new annotation by hand. */
export function newAnnotationToolData(tool: AnnotationType, builtIn: AnnotationData): AnnotationData {
  const defaults = useAnnotationToolPreferences.getState().tools[tool]?.defaults;
  if (!defaults) return builtIn;
  const data = { ...builtIn, ...defaults.properties };
  if (isNote(tool) && defaults.properties.backgroundColor) data.borderColor = defaults.properties.backgroundColor;
  if (tool === 'stamp' && defaults.stampWording !== undefined) data.text = defaults.stampWording;
  return data;
}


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
    const value = readStyleValue(type, field, raw);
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

let appearanceWrite = Promise.resolve();
export async function updateAppearancePreferences(patch: Partial<AppearancePreferences>): Promise<void> {
  await loadAnnotationToolPreferences();
  const next = readAppearancePreferences({ ...useAppearancePreferences.getState(), ...patch });
  useAppearancePreferences.setState(next);
  // Serialize writes so an older asynchronous save cannot overwrite a newer edit.
  appearanceWrite = appearanceWrite.then(async () => {
    if (!database || useAnnotationToolPreferences.getState().storage !== 'available') return;
    try { await (await database).put('appearance', next, 'settings'); }
    catch { useAnnotationToolPreferences.setState({ storage: 'session-only' }); }
  });
  return appearanceWrite;
}

export async function saveAppearancePreset(name: string, snapshot: AppearanceSnapshot, id = crypto.randomUUID()): Promise<boolean> {
  await loadAnnotationToolPreferences();
  const valid = sanitizeAppearanceSnapshot(snapshot);
  if (!valid || !name.trim()) return false;
  const presets = useAppearancePreferences.getState().presets.filter(p => p.id !== id);
  await updateAppearancePreferences({ presets: [...presets, { id, name: name.trim().slice(0, 120), snapshot: valid }] });
  return true;
}

export async function deleteAppearancePreset(id: string): Promise<void> {
  await loadAnnotationToolPreferences();
  await updateAppearancePreferences({ presets: useAppearancePreferences.getState().presets.filter(p => p.id !== id) });
}

export function exportAppearancePresets(): string {
  return JSON.stringify({ version: 1, presets: useAppearancePreferences.getState().presets }, null, 2);
}

export async function importAppearancePresets(json: string): Promise<{ imported: number; rejected: number }> {
  await loadAnnotationToolPreferences();
  const parsed: unknown = JSON.parse(json);
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.presets)) throw new Error('Unsupported appearance preset file.');
  const accepted = readAppearancePreferences({ presets: parsed.presets }).presets;
  const existing = useAppearancePreferences.getState().presets;
  const additions = accepted.map(p => ({ ...p, id: crypto.randomUUID() }));
  await updateAppearancePreferences({ presets: [...existing, ...additions] });
  return { imported: additions.length, rejected: parsed.presets.length - additions.length };
}

/** Merge compatible appearance into a placement tool, never copy text/geometry. */
export async function saveCrossTypeAppearanceDefaults(type: AnnotationType, properties: AnnotationData): Promise<boolean> {
  await loadAnnotationToolPreferences();
  const accepted = readAnnotationDefaultProperties(type, properties);
  if (!Object.keys(accepted).length) return false;
  const existing = useAnnotationToolPreferences.getState().tools[type]?.defaults;
  await updatePreference(type, { defaults: { ...existing, properties: { ...existing?.properties, ...accepted } } });
  return true;
}
