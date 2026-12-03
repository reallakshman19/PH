import type { Point2D } from '@/core/cad-geometry/types';
import type { SceneRect } from '@/core/cad-geometry/sourceScene';

export type SchematicNodeKind = 'junction' | 'equipment' | 'valve' | 'instrument' | 'off-page';
export type SchematicLinkKind = 'process' | 'signal';

export interface SchematicNode {
  id: string;
  kind: SchematicNodeKind;
  label: string;
  /** Page coordinates for evidence and rendering only; never plant coordinates. */
  point: Point2D;
}

export interface SchematicLink {
  id: string;
  kind: SchematicLinkKind;
  from: string;
  to: string;
  waypoints: Point2D[];
}

export interface SchematicGraph {
  readonly nodes: readonly SchematicNode[];
  readonly links: readonly SchematicLink[];
}

export const EMPTY_SCHEMATIC: SchematicGraph = { nodes: [], links: [] };
export const MAX_SCHEMATIC_WAYPOINTS = 64;

export function isSchematicPoint(point: Point2D, region: SceneRect) {
  return Number.isFinite(point.x) && Number.isFinite(point.y)
    && point.x >= region.x && point.x <= region.x + region.width
    && point.y >= region.y && point.y <= region.y + region.height;
}

export function addSchematicNode(graph: SchematicGraph, node: SchematicNode, region: SceneRect): SchematicGraph {
  if (graph.nodes.length >= 128) throw new Error('This preview has reached its 128-symbol limit.');
  if (!isSchematicPoint(node.point, region)) throw new Error('Place the symbol inside the selected PDF region.');
  if (!node.id || graph.nodes.some(existing => existing.id === node.id)) throw new Error('This symbol already exists.');
  const label = node.label.trim();
  if (!label || label.length > 80) throw new Error('Enter a label up to 80 characters before placing the symbol.');
  return { ...graph, nodes: [...graph.nodes, { ...node, label }] };
}

export function addSchematicLink(graph: SchematicGraph, link: SchematicLink, region: SceneRect): SchematicGraph {
  if (graph.links.length >= 256) throw new Error('This preview has reached its 256-link limit.');
  if (!link.id || graph.links.some(existing => existing.id === link.id)) throw new Error('This link already exists.');
  if (!link.from || !link.to || link.from === link.to
    || !graph.nodes.some(node => node.id === link.from)
    || !graph.nodes.some(node => node.id === link.to)) {
    throw new Error('Select two different confirmed symbols for the link.');
  }
  if (link.waypoints.length > MAX_SCHEMATIC_WAYPOINTS || link.waypoints.some(point => !isSchematicPoint(point, region))) {
    throw new Error('Link waypoints must be inside the selected region.');
  }
  // Order is a trace presentation choice, not a direction of flow.
  if (graph.links.some(e => e.kind === link.kind &&
    ((e.from === link.from && e.to === link.to) || (e.from === link.to && e.to === link.from)))) {
    throw new Error('These symbols already have this kind of link.');
  }
  return { ...graph, links: [...graph.links, link] };
}

/**
 * Group explicit links only through a marked junction. A shared device symbol
 * does not imply its ports, contacts, or signals are internally connected.
 */
export function schematicGroups(graph: SchematicGraph, kind: SchematicLinkKind): string[][] {
  const links = graph.links.filter(link => link.kind === kind);
  const junctions = new Set(graph.nodes.filter(node => node.kind === 'junction').map(node => node.id));
  const atJunction = new Map<string, number[]>();
  links.forEach((link, i) => {
    for (const id of [link.from, link.to]) {
      if (!junctions.has(id)) continue;
      const here = atJunction.get(id);
      if (here) here.push(i);
      else atJunction.set(id, [i]);
    }
  });
  const visited = new Set<number>(), groups: string[][] = [];
  for (let start = 0; start < links.length; start++) {
    if (visited.has(start)) continue;
    const nodes = new Set<string>(), todo = [start];
    visited.add(start);
    while (todo.length) {
      const link = links[todo.pop()!];
      for (const id of [link.from, link.to]) {
        nodes.add(id);
        for (const next of atJunction.get(id) ?? []) if (!visited.has(next)) { visited.add(next); todo.push(next); }
      }
    }
    groups.push([...nodes]);
  }
  return groups;
}
