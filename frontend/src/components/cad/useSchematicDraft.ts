import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';
import { schematicInRegion } from '@/core/schematic/schematicProjectCodec';
import { commitSchematicPage, useSchematicProject } from '@/core/schematic/schematicProjectStore';
import { useMemo, useState } from 'react';
import type { Point2D } from '@/core/cad-geometry/types';
import {
  addSchematicLink, addSchematicNode, EMPTY_SCHEMATIC, isSchematicPoint,
  MAX_SCHEMATIC_WAYPOINTS, schematicGroups,
  type SchematicGraph, type SchematicLinkKind, type SchematicNodeKind,
} from '@/core/schematic/connectivity';

export function useSchematicDraft(preview: SourceScenePreview) {
  const { scene, owner } = preview;
  const { region, pageNumber, width:pageWidth, height:pageHeight } = scene;
  const project = useSchematicProject();
  const source = owner.session.workingBytes ?? owner.session.originalBytes;
  const sameSession = project.generation === owner.generation;
  const stored = sameSession && project.bytes === source ? project.pages.find(p => p.pageNumber === pageNumber) : undefined;
  const blocked = sameSession && project.bytes !== source && project.pages.length > 0
    ? 'The saved schematic belongs to an earlier PDF revision and was not applied.'
    : stored && (Math.abs(stored.pageWidth - pageWidth) > .01 || Math.abs(stored.pageHeight - pageHeight) > .01)
      ? 'The saved schematic page size does not match this view. Its marks were not applied.' : '';
  const fullGraph = !blocked && stored ? stored.graph : EMPTY_SCHEMATIC;
  const [history, setHistory] = useState<readonly SchematicGraph[]>([]);
  const [tool, setTool] = useState<'idle' | 'node' | 'trace'>('idle');
  const [nodeKind, setNodeKind] = useState<SchematicNodeKind>('junction');
  const [label, setLabel] = useState('');
  const [linkKind, setLinkKind] = useState<SchematicLinkKind>('process');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [waypoints, setWaypoints] = useState<Point2D[]>([]);
  const [error, setError] = useState('');
  const graph = useMemo(() => schematicInRegion(fullGraph,region), [fullGraph,region]);
  function save(next: SchematicGraph) {
    if (blocked) throw new Error(blocked);
    commitSchematicPage(owner,{pageNumber,pageWidth,pageHeight,graph:next},stored);
    setHistory([...history.slice(-31),fullGraph]);
  }
  const fromNode = graph.nodes.find(node => node.id === from);
  const toNode = graph.nodes.find(node => node.id === to);
  const trace = useMemo(() => tool === 'trace' && fromNode ? [fromNode.point, ...waypoints] : [], [fromNode, tool, waypoints]);
  const groups = useMemo(() => ({
    process: schematicGroups(graph, 'process').length,
    signal: schematicGroups(graph, 'signal').length,
  }), [graph]);

  function cancel() {
    setTool('idle');
    setWaypoints([]);
    setError('');
  }
  function placeNode() {
    cancel();
    if (!label.trim()) { setError('Enter a label before placing a symbol.'); return; }
    setTool('node');
  }
  function startTrace() {
    if (!fromNode || !toNode || from === to) {
      setError('Select two different symbols before tracing.');
      return;
    }
    cancel();
    setTool('trace');
  }
  function click(point: Point2D) {
    if (tool === 'idle') return;
    if (!isSchematicPoint(point, region)) { setError('Select a point inside the PDF region.'); return; }
    setError('');
    try {
      if (tool === 'node') {
        const next = addSchematicNode(fullGraph, { id: crypto.randomUUID(), kind: nodeKind, label, point }, region);
        save(next);
        setLabel('');
        setTool('idle');
      } else {
        if (waypoints.length >= MAX_SCHEMATIC_WAYPOINTS) throw new Error('The trace reached its 64-waypoint limit.');
        setWaypoints([...waypoints, point]);
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to record the point.'); }
  }
  function commitLink() {
    try {
      if (!fromNode || !toNode) throw new Error('Select two symbols inside this view.');
      const next = addSchematicLink(fullGraph, { id: crypto.randomUUID(), kind: linkKind, from, to, waypoints }, region);
      save(next);
      cancel();
      setFrom('');
      setTo('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to record the link.'); }
  }
  function undo() {
    const previous = history.at(-1);
    if (!previous || blocked) return;
    try {
      commitSchematicPage(owner,{pageNumber,pageWidth,pageHeight,graph:previous},stored);
      setHistory(history.slice(0,-1));
      setFrom('');
      setTo('');
      cancel();
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to undo the schematic edit.'); }
  }
  return {
    graph, trace, groups, tool, nodeKind, setNodeKind, label, setLabel,
    linkKind, setLinkKind, from, setFrom, to, setTo,
    click, cancel, placeNode, startTrace, commitLink, undo, error,
    canUndo: history.length > 0 && !blocked, blocked,
    outside: fullGraph.nodes.length - graph.nodes.length + fullGraph.links.length - graph.links.length,
    waypoints: waypoints.length, hasEndpoints: Boolean(fromNode && toNode && from !== to),
  };
}
