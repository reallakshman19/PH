import { create } from 'zustand';
import { validateDefaultStampWording } from '../pdf-annotations/stampTextLayout';
import { isAnnotationType, type AnnotationType } from './annotationTypes';
import type { AnnotationData } from './types';

import { openAppearancePreferenceDatabase, type Preferences, type StorageStatus, type ToolPreference } from '../appearance-tools/preferenceDatabase';
import { isNote, isRecord, readStyleValue } from '../appearance-tools/validation';
import { loadAppearancePreferences } from '../appearance-tools/preferences';
export * from '../appearance-tools/preferences';
import { toolFields, type StyleField } from './appearanceCapabilities';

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

let database: ReturnType<typeof openAppearancePreferenceDatabase> | undefined;
let initialization: Promise<void> | undefined;

export function loadAnnotationToolPreferences(): Promise<void> {
  if (initialization) return initialization;
  useAnnotationToolPreferences.setState({ storage: 'loading' });
  initialization = (async () => {
    try {
      database = openAppearancePreferenceDatabase();
      const db = await database;
      const records = await Promise.all((await db.getAll('tools')).map(readPreference));
      const tools: Preferences = {};
      for (const record of records) {
        if (record) tools[record.tool] = record;
      }
      await loadAppearancePreferences();
      useAnnotationToolPreferences.setState({ tools, storage: 'available' });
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


/** Merge compatible appearance into a placement tool, never copy text/geometry. */
export async function saveCrossTypeAppearanceDefaults(type: AnnotationType, properties: AnnotationData): Promise<boolean> {
  await loadAnnotationToolPreferences();
  const accepted = readAnnotationDefaultProperties(type, properties);
  if (!Object.keys(accepted).length) return false;
  const existing = useAnnotationToolPreferences.getState().tools[type]?.defaults;
  await updatePreference(type, { defaults: { ...existing, properties: { ...existing?.properties, ...accepted } } });
  return true;
}
