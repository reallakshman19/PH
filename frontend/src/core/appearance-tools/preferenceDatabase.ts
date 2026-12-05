import { openDB, type DBSchema } from 'idb';
import type { AnnotationType } from '../annotations/annotationTypes';
import type { AnnotationData } from '../annotations/types';
import type { AppearancePreferences } from './preferences';

export interface DefaultProperties {
  properties: AnnotationData;
  stampWording?: string;
}

export interface ToolPreference {
  tool: AnnotationType;
  keepSelected?: boolean;
  defaults?: DefaultProperties;
}

export type Preferences = Partial<Record<AnnotationType, ToolPreference>>;
export type StorageStatus = 'idle' | 'loading' | 'available' | 'session-only';

export interface ToolPreferenceDb extends DBSchema {
  tools: { key: AnnotationType; value: ToolPreference };
  appearance: { key: 'settings'; value: AppearancePreferences };
}


let database: ReturnType<typeof openDB<ToolPreferenceDb>> | undefined;
export function openAppearancePreferenceDatabase() {
  database ??= openDB<ToolPreferenceDb>('pdf-hub-annotation-tool-preferences', 2, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('tools')) db.createObjectStore('tools', { keyPath: 'tool' });
      if (!db.objectStoreNames.contains('appearance')) db.createObjectStore('appearance');
    },
  });
  return database;
}
