import type { useSchematicDraft } from './useSchematicDraft';

const quantity = (n: number, term: string) => `${n} ${term}${n === 1 ? '' : 's'}`;

export function SchematicDraftControls({ draft }: { draft: ReturnType<typeof useSchematicDraft> }) {
  const names = new Map(draft.graph.nodes.map(n => [n.id, n.label]));
  const processLinks = draft.graph.links.filter(l => l.kind === 'process').length;
  const signalLinks = draft.graph.links.length - processLinks;
  const offPage = draft.graph.nodes.filter(n => n.kind === 'off-page').length;
  const btn = 'rounded border px-2 py-1 disabled:opacity-40';
  return (
    <div className="space-y-1 border-t border-slate-300 pt-1 dark:border-slate-700" data-testid="schematic-draft">
      <div className="font-semibold">Schematic connectivity · manual review</div>
      <div>Mark symbols and confirm links on the PDF. Only marked junctions join links. Crossings and shared equipment do not. No scale, physical measurements, Takeoff totals, or 3D output from this preview.</div>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Schematic symbol type" value={draft.nodeKind} onChange={e => draft.setNodeKind(e.target.value as typeof draft.nodeKind)}>
          <option value="junction">Junction</option><option value="equipment">Equipment</option>
          <option value="valve">Valve</option><option value="instrument">Instrument</option><option value="off-page">Off-page connector</option>
        </select>
        <input className="rounded border px-1 py-0.5" aria-label="Schematic symbol label" placeholder="Symbol label" maxLength={80} value={draft.label} onChange={e => draft.setLabel(e.target.value)} />
        <button className={btn} type="button" onClick={draft.placeNode} disabled={Boolean(draft.blocked)}>Place symbol</button>
        <button className={btn} type="button" onClick={draft.undo} disabled={!draft.canUndo}>Undo schematic action</button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Schematic link type" value={draft.linkKind} onChange={e => {draft.cancel(); draft.setLinkKind(e.target.value as typeof draft.linkKind);}}>
          <option value="process">Process line</option><option value="signal">Signal line</option>
        </select>
        <select aria-label="First schematic symbol" value={draft.from} onChange={e => {draft.cancel(); draft.setFrom(e.target.value);}}>
          <option value="">First symbol</option>{draft.graph.nodes.map(n => <option key={n.id} value={n.id}>{n.label} ({n.kind})</option>)}
        </select>
        <select aria-label="Second schematic symbol" value={draft.to} onChange={e => {draft.cancel(); draft.setTo(e.target.value);}}>
          <option value="">Second symbol</option>{draft.graph.nodes.map(n => <option key={n.id} value={n.id}>{n.label} ({n.kind})</option>)}
        </select>
        <button className={btn} type="button" disabled={!draft.hasEndpoints || Boolean(draft.blocked)} onClick={draft.startTrace}>Trace bends</button>
        <button className={btn} type="button" disabled={!draft.hasEndpoints || Boolean(draft.blocked)} onClick={draft.commitLink}>Confirm link</button>
        {draft.tool !== 'idle' && <button className={btn} type="button" onClick={draft.cancel}>Cancel action</button>}
      </div>
      {draft.tool !== 'idle' && <div role="status">{draft.tool === 'node' ? 'Click the symbol location on the PDF.' : `Click each bend, then Confirm link. ${draft.waypoints} waypoints.`}</div>}
      {draft.blocked && <div role="alert">{draft.blocked}</div>}
      {draft.outside > 0 && <div>{draft.outside} schematic objects are outside this region. Open the full page to review them.</div>}
      {draft.error && <div role="alert">{draft.error}</div>}
      <div data-testid="schematic-summary">{quantity(draft.graph.nodes.length, 'symbol')} · {quantity(processLinks, 'process link')} ({quantity(draft.groups.process, 'group')}) · {quantity(signalLinks, 'signal link')} ({quantity(draft.groups.signal, 'group')}) · {quantity(offPage, 'unresolved off-page connector')}</div>
      <details>
        <summary>Review logical links</summary>
        <div data-testid="schematic-symbol-list"><strong>Symbols: </strong>{draft.graph.nodes.map(n => `${n.label} (${n.kind})`).join(' · ') || 'None'}</div>
        <ul className="max-h-24 overflow-auto" data-testid="schematic-link-list">
          {draft.graph.links.map(l => <li key={l.id}>{l.kind === 'process' ? 'Process' : 'Signal'}: {names.get(l.from)} ↔ {names.get(l.to)} ({quantity(l.waypoints.length, 'waypoint')})</li>)}
        </ul>
      </details>
      <div>Use Write → Save Project to keep this schematic review. No PDF annotations are written.</div>
    </div>
  );
}
