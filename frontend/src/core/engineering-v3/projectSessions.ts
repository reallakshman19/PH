import type { EditSession } from './editing';

// A small shared cache, independent of ZIP, PDF and recognition engine imports.
const projects = new Map<string, Map<string, EditSession>>();

/** Read existing project state without allocating an empty project on every PDF edit. */
export function peekEngineeringSessions(documentId:string):ReadonlyMap<string,EditSession>|undefined{return projects.get(documentId);}

export function engineeringSessions(documentId: string): Map<string, EditSession> {
  let map = projects.get(documentId);
  if (!map) {
    map = new Map();
    projects.set(documentId, map);
  }
  return map;
}
