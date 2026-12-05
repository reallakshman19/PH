import type { EditSession } from './editing';

// A small shared cache, independent of ZIP, PDF and recognition engine imports.
const projects = new Map<string, Map<string, EditSession>>();

export function engineeringSessions(documentId: string): Map<string, EditSession> {
  let map = projects.get(documentId);
  if (!map) {
    map = new Map();
    projects.set(documentId, map);
  }
  return map;
}
