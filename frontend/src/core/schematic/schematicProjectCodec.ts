import type { Point2D } from '@/core/cad-geometry/types';
import type { SceneRect } from '@/core/cad-geometry/sourceScene';
import {
  addSchematicLink, addSchematicNode, EMPTY_SCHEMATIC, isSchematicPoint,
  MAX_SCHEMATIC_WAYPOINTS, type SchematicGraph, type SchematicNodeKind,
} from './connectivity';

export interface SchematicPage {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  graph: SchematicGraph;
}

export interface SchematicProjectV1 {
  version: 1;
  sourcePdfSha256: string;
  pages: readonly SchematicPage[];
}

const MAX_PAGES = 64;
// Bounded sparse manifest extension; the separate CAD extent also fits the ZIP manifest budget.
const MAX_BYTES = 280_000;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9-]{1,64}$/;
const KINDS: readonly SchematicNodeKind[] = ['junction','equipment','valve','instrument','off-page'];

const invalid = (): never => { throw new Error('Invalid or unsupported schematic project data.'); };
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function id(value: unknown): string {
  return typeof value === 'string' && ID.test(value) ? value : invalid();
}
function point(value: unknown, box: SceneRect): Point2D {
  const raw = object(value);
  if (typeof raw.x !== 'number' || typeof raw.y !== 'number') return invalid();
  const pt = { x:raw.x, y:raw.y };
  return isSchematicPoint(pt,box) ? pt : invalid();
}

export function checkSchematicBudget(pages: readonly SchematicPage[]): void {
  if (pages.length > MAX_PAGES || new TextEncoder().encode(JSON.stringify(pages)).byteLength > MAX_BYTES) {
    throw new Error('This project reached the schematic storage limit. Existing review data is unchanged.');
  }
}

export function parseSchematicProject(raw: unknown, sourceSha256: string | undefined): SchematicProjectV1 {
  const root = object(raw);
  if (root.version !== 1 || typeof root.sourcePdfSha256 !== 'string' || !DIGEST.test(root.sourcePdfSha256)
    || !Array.isArray(root.pages) || root.pages.length === 0 || root.pages.length > MAX_PAGES) return invalid();
  if (root.sourcePdfSha256 !== sourceSha256) throw new Error('Schematic review belongs to a different source PDF.');

  const seen = new Set<number>();
  const pages = root.pages.map((raw: unknown): SchematicPage => {
    const { pageNumber, pageWidth, pageHeight, graph: rawGraph } = object(raw);
    if (typeof pageNumber !== 'number' || !Number.isSafeInteger(pageNumber) || pageNumber < 1 || seen.has(pageNumber)
      || typeof pageWidth !== 'number' || !(pageWidth > 0 && pageWidth <= 200_000)
      || typeof pageHeight !== 'number' || !(pageHeight > 0 && pageHeight <= 200_000)) return invalid();
    seen.add(pageNumber);
    const box: SceneRect = { x:0, y:0, width:pageWidth, height:pageHeight };
    const {nodes, links} = object(rawGraph);
    if (!Array.isArray(nodes) || nodes.length === 0 || nodes.length > 128 || !Array.isArray(links) || links.length > 256) return invalid();
    let graph = EMPTY_SCHEMATIC;
    for (const rawNode of nodes) {
      const node = object(rawNode);
      if (!KINDS.includes(node.kind as SchematicNodeKind) || typeof node.label !== 'string') return invalid();
      graph = addSchematicNode(graph,{id:id(node.id),kind:node.kind as SchematicNodeKind,label:node.label,point:point(node.point,box)},box);
    }
    for (const rawLink of links) {
      const link = object(rawLink);
      if ((link.kind !== 'process' && link.kind !== 'signal') || !Array.isArray(link.waypoints)
        || link.waypoints.length > MAX_SCHEMATIC_WAYPOINTS) return invalid();
      graph = addSchematicLink(graph, {id:id(link.id),kind:link.kind,from:id(link.from),to:id(link.to),
        waypoints:link.waypoints.map(value => point(value,box))},box);
    }
    return { pageNumber, pageWidth, pageHeight, graph };
  });
  checkSchematicBudget(pages);
  return {version:1, sourcePdfSha256:root.sourcePdfSha256, pages};
}

/** A region view hides incomplete links instead of inferring connections at its clip boundary. */
export function schematicInRegion(graph: SchematicGraph, region: SceneRect): SchematicGraph {
  const nodes = graph.nodes.filter(node => isSchematicPoint(node.point,region));
  const ids = new Set(nodes.map(node => node.id));
  const links = graph.links.filter(link => ids.has(link.from) && ids.has(link.to)
    && link.waypoints.every(pt => isSchematicPoint(pt,region)));
  return { nodes, links };
}
