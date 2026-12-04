import { openDB, type DBSchema } from 'idb';
import { create } from 'zustand';
import { validateDefaultStampWording } from '../pdf-annotations/stampTextLayout';
import { isAnnotationType, type AnnotationType } from './annotationTypes';
import { FREE_TEXT_FONTS, freeTextFace, MAX_FREE_TEXT_FONT_SIZE, MIN_FREE_TEXT_FONT_SIZE } from './freeTextTypography';
import type { AnnotationData } from './types';

const stroke = ['borderColor', 'borderWidth', 'opacity'] as const;
const box = ['backgroundColor', ...stroke, 'borderStyle'] as const;
const freeText = [
  ...box, 'textColor', 'fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'textAlign', 'autoSize',
] as const;
const line = [...stroke, 'borderStyle', 'lineStartCap', 'lineEndCap'] as const;

// An empty list means the placement can repeat but the appearance is fixed.
// A null entry belongs to a separate workflow without manual annotation placement.
const toolFields = {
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

type StyleField = NonNullable<(typeof toolFields)[AnnotationType]>[number];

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
      database = openDB<ToolPreferenceDb>('pdf-hub-annotation-tool-preferences', 1, {
        upgrade(db) {
          db.createObjectStore('tools', { keyPath: 'tool' });
        },
      });
      const db = await database;
      const records = await Promise.all((await db.getAll('tools')).map(readPreference));
      const tools: Preferences = {};
      for (const record of records) {
        if (record) tools[record.tool] = record;
      }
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
