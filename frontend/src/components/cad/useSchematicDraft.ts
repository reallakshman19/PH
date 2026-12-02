import { useMemo, useState } from 'react';
import type { Point2D } from '@/core/cad-geometry/types';
import type { SceneRect } from '@/core/cad-geometry/sourceScene';
import {
  addSchematicLink, addSchematicNode, EMPTY_SCHEMATIC, isSchematicPoint,
  MAX_SCHEMATIC_WAYPOINTS, schematicGroups,
  type SchematicGraph, type SchematicLinkKind, type SchematicNodeKind,
} from '@/core/schematic/connectivity';

export function useSchematicDraft(region: SceneRect) {
  const [history, setHistory] = useState<readonly SchematicGraph[]>([]);
  const [tool, setTool] = useState<'idle' | 'node' | 'trace'>('idle');
  const [nodeKind, setNodeKind] = useState<SchematicNodeKind>('junction');
  const [label, setLabel] = useState('');
  const [linkKind, setLinkKind] = useState<SchematicLinkKind>('process');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [waypoints, setWaypoints] = useState<Point2D[]>([]);
  const [error, setError] = useState('');
  const graph = history.at(-1) ?? EMPTY_SCHEMATIC;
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
        const next = addSchematicNode(graph, { id: crypto.randomUUID(), kind: nodeKind, label, point }, region);
        setHistory([...history.slice(-31), next]);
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
      const next = addSchematicLink(graph, { id: crypto.randomUUID(), kind: linkKind, from, to, waypoints }, region);
      setHistory([...history.slice(-31), next]);
      cancel();
      setFrom('');
      setTo('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to record the link.'); }
  }
  function undo() {
    if (history.length < 2 && graph.nodes.length + graph.links.length > 1) return;
    setHistory(history.slice(0,-1));
    setFrom('');
    setTo('');
    cancel();
  }
  return {
    graph, trace, groups, tool, nodeKind, setNodeKind, label, setLabel,
    linkKind, setLinkKind, from, setFrom, to, setTo,
    click, cancel, placeNode, startTrace, commitLink, undo, error,
    canUndo: history.length > 1 || graph.nodes.length + graph.links.length === 1,
    waypoints: waypoints.length, hasEndpoints: Boolean(fromNode && toNode && from !== to),
  };
}
