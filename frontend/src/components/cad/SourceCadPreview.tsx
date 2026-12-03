import { cadPathSha256, type CadPathEdit } from '@/core/cad-geometry/cadProjectCodec';
import { editsForCadPreview, replaceCadPreviewEdit, useCadProjectEdits } from '@/core/cad-modeling/cadProjectEditsStore';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { sceneIntersects, type SourceScenePath } from '@/core/cad-geometry/sourceScene';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';

import { useSchematicDraft } from './useSchematicDraft';
import { SchematicDraftControls } from './SchematicDraftControls';
import { drawSchematicOverlay } from './schematicOverlay';

import { usePlanCalibration } from './usePlanCalibration';
import { PlanCalibrationControls } from './PlanCalibrationControls';
import { drawPlanCalibration } from './planCalibrationOverlay';
import { useStraightCenterline } from './useStraightCenterline';
import { StraightCenterlineControls } from './StraightCenterlineControls';
import { drawStraightCenterline } from './straightCenterlineOverlay';
import { useElbowReview } from './useElbowReview';
import { ElbowReviewControls } from './ElbowReviewControls';
import { drawElbowReview } from './elbowReviewOverlay';
import { Hand, MousePointer2, ZoomIn, ZoomOut } from 'lucide-react';
import { useSourceCadViewport } from './useSourceCadViewport';

type EditUndo = { id: string; previous?: CadPathEdit };

function buildPath(shape: SourceScenePath, dx: number, dy: number) {
  const path = new Path2D();
  for (const sub of shape.subpaths) for (const op of sub.operations) {
    switch (op.type) {
      case 'move': path.moveTo(op.point.x + dx, op.point.y + dy); break;
      case 'line': path.lineTo(op.point.x + dx, op.point.y + dy); break;
      case 'curve': path.bezierCurveTo(op.p1.x+dx, op.p1.y+dy, op.p2.x+dx, op.p2.y+dy, op.p3.x+dx, op.p3.y+dy); break;
      case 'close': path.closePath(); break;
    }
  }
  return path;
}

export function SourceCadPreview({ preview }: { preview: SourceScenePreview }) {
  const { scene, reference } = preview;
  const viewport=useSourceCadViewport(preview);
  const {display,setDisplay,layer,setLayer,zoom,hand,setHand,bounds,offset,host,scale,visible,extent}=viewport;
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedDigest, setSelectedDigest] = useState<string | null>(null);
  const [undo, setUndo] = useState<EditUndo[]>([]);
  const [editError, setEditError] = useState('');
  const [pathHashes, setPathHashes] = useState(() => new Map(preview.verifiedPathHashes));
  const selectionToken = useRef(0);
  const edits = useCadProjectEdits(state => state.edits);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { region } = scene;
  const schematic = useSchematicDraft(preview);
  const plan = usePlanCalibration(region);
  const {box:planBox,a:planA,b:planB,measurement:planMeasurement,first:planFirst} = plan;
  const centerline = useStraightCenterline(scene.paths,plan.fit,planBox);
  const centerlineAttempt = centerline.attempt;
  const elbow = useElbowReview(scene.paths,plan.fit,planBox);
  const elbowDraft = elbow.draft;
  const raster = useMemo(() => {
    const source = document.createElement('canvas');
    source.width = reference.width; source.height = reference.height;
    source.getContext('2d')?.putImageData(reference, 0, 0);
    return source;
  }, [reference]);
  const latestById = useMemo(() => new Map(
    (edits === editsForCadPreview(preview.owner) ? edits : [])
      .filter(edit => edit.pageNumber === scene.pageNumber && pathHashes.get(edit.pathId) === edit.pathSha256)
      .map(edit => [edit.pathId, edit]),
  ), [edits, pathHashes, preview.owner, scene.pageNumber]);
  const shown = useMemo(() => scene.paths.filter(p => !layer || p.layerName === layer), [scene.paths, layer]);
  const frame = useRef<{ shape: SourceScenePath; path: Path2D }[]>([]);
  useLayoutEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext('2d');
    if (!node || !ctx || bounds.width <= 0 || bounds.height <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    node.width = Math.ceil(bounds.width * dpr);
    node.height = Math.ceil(bounds.height * dpr);
    ctx.setTransform(scale*dpr, 0, 0, scale*dpr, -visible.x*scale*dpr, -visible.y*scale*dpr);
    ctx.fillStyle = '#fff';
    ctx.fillRect(visible.x, visible.y, visible.width, visible.height);
    ctx.save();
    ctx.beginPath(); ctx.rect(extent.x, extent.y, extent.width, extent.height); ctx.clip();
    if (display !== 'paths') {
      ctx.globalAlpha = display === 'overlay' ? 0.38 : (display === 'schematic' || display === 'plan') ? 0.65 : 1;
      if (raster.width && raster.height) ctx.drawImage(raster, 0, 0, scene.width, scene.height);
      ctx.globalAlpha = 1;
    }
    if(viewport.mode==='page'&&extent!==region){
      ctx.setLineDash([5/scale,3/scale]);ctx.strokeStyle='#0369a1';ctx.lineWidth=1.5/scale;
      ctx.strokeRect(region.x,region.y,region.width,region.height);ctx.setLineDash([]);
    }
    ctx.beginPath();ctx.rect(region.x,region.y,region.width,region.height);ctx.clip();
    frame.current = [];
    if (display === 'schematic') drawSchematicOverlay(ctx, schematic.graph, scale, schematic.trace);
    if (display === 'plan') {
      drawPlanCalibration(ctx, {box:planBox,a:planA,b:planB,measurement:planMeasurement,first:planFirst}, scale);
      drawStraightCenterline(ctx,centerlineAttempt,scale);
      drawElbowReview(ctx,elbowDraft,scale);
    }
    if (display === 'paths' || display === 'overlay') for (const shape of shown) {
      const edit = latestById.get(shape.id);
      if (edit?.hidden) continue;
      const dx = edit?.x ?? 0, dy = edit?.y ?? 0;
      const box = { ...shape.bounds, x: shape.bounds.x + dx, y: shape.bounds.y + dy };
      if (!sceneIntersects(visible, box) || !sceneIntersects(region, box)) continue;
      const path = buildPath(shape, dx, dy);
      frame.current.push({ shape, path });
      const op = shape.paintingOp;
      const color = shape.id === selected ? '#be123c' : display === 'overlay' ? '#0369a1' : undefined;
      if (op.includes('fill')) {
        ctx.fillStyle = color ?? shape.fillColor ?? '#111';
        ctx.fill(path, op.includes('even-odd') ? 'evenodd' : 'nonzero');
      }
      if (op.includes('stroke') || shape.id === selected) {
        ctx.strokeStyle = color ?? shape.strokeColor ?? '#111';
        ctx.lineWidth = shape.id === selected ? Math.max(2/scale, shape.strokeWidth) : Math.max(.2/scale, shape.strokeWidth);
        ctx.setLineDash(shape.dashArray ?? []);
        ctx.lineDashOffset = shape.dashPhase ?? 0;
        ctx.stroke(path);
      }
    }
    ctx.restore();
  }, [bounds, scale, visible, region, extent, viewport.mode, display, raster, scene.width, scene.height, shown, latestById, selected, schematic.graph, schematic.trace, planBox, planA, planB, planMeasurement, planFirst, centerlineAttempt, elbowDraft]);
  function clearSelection() {
    selectionToken.current++;
    setSelected(null);
    setSelectedDigest(null);
  }
  async function selectPath(path: SourceScenePath | null) {
    clearSelection();
    setEditError('');
    if (!path) return;
    const token = selectionToken.current;
    try {
      const hash = pathHashes.get(path.id) ?? await cadPathSha256(path);
      if (selectionToken.current !== token) return;
      // A stale saved edit must not be silently retargeted or overwritten.
      const saved = editsForCadPreview(preview.owner).find(edit => edit.pathId === path.id);
      if (saved && saved.pathSha256 !== hash) {
        setEditError('A saved edit no longer matches this source path. It was not applied or overwritten.');
        return;
      }
      setPathHashes(previous => previous.get(path.id) === hash ? previous : new Map(previous).set(path.id, hash));
      setSelected(path.id);
      setSelectedDigest(hash);
    } catch {
      if (selectionToken.current === token) setEditError('The selected source path could not be verified.');
    }
  }
  function editSelected(dx: number, dy: number, hidden = false) {
    if (!selected || !selectedDigest) return;
    const previous = latestById.get(selected);
    const { x, y } = { x: (previous?.x ?? 0) + dx, y: (previous?.y ?? 0) + dy };
    try {
      replaceCadPreviewEdit(preview.owner, selected, hidden || x || y
        ? { pageNumber: scene.pageNumber, pathId: selected, pathSha256: selectedDigest, x, y, hidden }
        : undefined);
      setUndo([...undo.slice(-63), { id: selected, previous }]);
      setEditError('');
      if (hidden) clearSelection();
    } catch (error) { setEditError(error instanceof Error ? error.message : 'CAD path edit failed.'); }
  }
  function undoEdit() {
    const record = undo.at(-1);
    if (!record) return;
    try {
      replaceCadPreviewEdit(preview.owner, record.id, record.previous);
      setUndo(undo.slice(0,-1));
      setEditError('');
    } catch (error) { setEditError(error instanceof Error ? error.message : 'CAD path undo failed.'); }
  }
  const isRegion = region.x > 0 || region.y > 0 || region.width < scene.width || region.height < scene.height;
  return (
    <section className="flex min-h-0 flex-1 flex-col" data-testid="source-cad-preview"
      onKeyDown={event=>{
        if(event.key!=='Escape')return;
        if(viewport.cancelGesture()) { /* stay in this view */ }
        else if(display==='schematic'&&schematic.tool!=='idle')schematic.cancel();
        else if(display==='plan'&&elbow.picking)elbow.clear();
        else if(display==='plan'&&centerline.picking)centerline.cancel();
        else if(display==='plan'&&plan.target)plan.cancel();
        else if(hand)setHand(false);
        else return;
        event.preventDefault();event.stopPropagation();
      }}>
      <div className="space-y-1 border-b border-slate-300 bg-white p-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
        <div data-testid="source-cad-count" className="font-medium">Page {scene.pageNumber}{isRegion ? ' region' : ''}: {shown.length.toLocaleString('en-US')} source {shown.length === 1 ? 'path' : 'paths'}</div>
        <div data-testid="source-cad-receipt">No 2,500-object cutoff. {scene.outside.toLocaleString('en-US')} outside selection; {(scene.paths.length-shown.length).toLocaleString('en-US')} excluded by layer filter. PDF reference shows page content (not annotations). Text, images and clipping remain reference-only; path overlay is approximate ({scene.imageOps} image, {scene.clipOps} clip operations on page).</div>
        <div data-testid="source-cad-project-count">{latestById.size} CAD {latestById.size === 1 ? 'edit' : 'edits'} in this view. Use Write → Save Project to keep them. PDF and Pipe Runs are unchanged.</div>
        {!!preview.withheldEdits && <div role="status">{preview.withheldEdits} saved CAD edits did not match a source path and were not applied.</div>}
        {editError && <div role="alert">{editError}</div>}
        <div className="flex flex-wrap items-center gap-2">
          {([['source','PDF reference'],['overlay','Overlay'],['paths','Paths only'],['schematic','Schematic'],['plan','Scaled Plan']] as const).map(([key,label]) =>
            <button className="rounded border px-2 py-1 aria-pressed:bg-sky-100 aria-pressed:text-slate-900" type="button" key={key} aria-pressed={display===key} onClick={() => { setDisplay(key); if (key==='source' || key==='schematic' || key==='plan') clearSelection(); if (key!=='schematic') schematic.cancel(); if (key!=='plan') plan.cancel(); }}>{label}</button>)}
          {display !== 'schematic' && display !== 'plan' && !!scene.layers.length && <select aria-label="CAD preview layer" value={layer} onChange={e => { setLayer(e.target.value); clearSelection(); setDisplay('overlay'); }}>
            <option value="">All layers</option>{scene.layers.map(name => <option key={name}>{name}</option>)}
          </select>}
          {display !== 'schematic' && display !== 'plan' && <>
          <button type="button" disabled={!selected} className="disabled:opacity-40" onClick={() => editSelected(4,0)}>Nudge right</button>
          <button type="button" disabled={!selected} className="disabled:opacity-40" onClick={() => editSelected(0,0,true)}>Hide path</button>
          <button type="button" disabled={!undo.length} className="disabled:opacity-40" onClick={undoEdit}>Undo preview edit</button>
          {selected && <span data-testid="source-cad-selected">Selected: {selected}</span>}
          </>}
        </div>
        <div role="toolbar" aria-label="2D Canvas navigation" className="flex flex-wrap items-center gap-1.5">
          <button type="button" className="inline-flex min-h-7 items-center gap-1 rounded border px-1.5 aria-pressed:bg-sky-100 aria-pressed:text-slate-900" onClick={()=>setHand(false)} aria-pressed={!hand}><MousePointer2 size={14} aria-hidden="true" />Select</button>
          <button type="button" className="inline-flex min-h-7 items-center gap-1 rounded border px-1.5 aria-pressed:bg-sky-100 aria-pressed:text-slate-900" onClick={()=>setHand(true)} aria-pressed={hand}><Hand size={14} aria-hidden="true" />Pan</button>
          <button type="button" className="rounded border p-1 disabled:opacity-40" aria-label="Zoom out" disabled={zoom<=1} onClick={()=>viewport.zoomTo(zoom/1.5)}><ZoomOut size={16} aria-hidden="true" /></button>
          <button type="button" className="rounded border p-1 disabled:opacity-40" aria-label="Zoom in" disabled={zoom>=8} onClick={()=>viewport.zoomTo(zoom*1.5)}><ZoomIn size={16} aria-hidden="true" /></button>
          <label>Zoom <select aria-label="CAD preview zoom" value={zoom} onChange={e=>viewport.zoomTo(Number(e.target.value))}>
            <option value={1}>Fit</option><option value={2}>2×</option><option value={4}>4×</option>
            {![1,2,4].includes(zoom)&&<option value={zoom}>{Math.round(zoom*100)}%</option>}
          </select></label>
          <button type="button" className="rounded border px-1.5 py-1" onClick={()=>viewport.fit('page')}>Fit Page</button>
          {isRegion&&<button type="button" className="rounded border px-1.5 py-1" onClick={()=>viewport.fit('region')}>Fit Region</button>}
        </div>
        {display === 'schematic' && <SchematicDraftControls draft={schematic} />}
        {display === 'plan' && <>
          <PlanCalibrationControls plan={{...plan,start:next=>{centerline.cancel();elbow.clear();plan.start(next);}}} />
          <StraightCenterlineControls centerline={centerline} enabled={Boolean(plan.fit&&planBox)} onBegin={()=>{plan.cancel();elbow.clear();centerline.begin();}} />
          <ElbowReviewControls review={elbow} enabled={Boolean(plan.fit&&planBox)} onBegin={()=>{plan.cancel();if(centerline.picking)centerline.cancel();elbow.begin();}} />
        </>}
      </div>
      <div ref={host} data-testid="source-cad-viewport" className="min-h-0 flex-1 overflow-auto bg-white [scrollbar-gutter:stable]" onScroll={viewport.syncScroll}>
        <div style={{ position: 'relative', width: Math.max(bounds.width,extent.width*scale), height: Math.max(bounds.height,extent.height*scale) }}>
          <canvas ref={canvas} data-testid="source-cad-canvas" aria-label="Source-linked PDF CAD preview" role="img" tabIndex={0} className="focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-600"
            {...viewport.handlers}
            style={{ position:'absolute', left:offset.x, top:offset.y, width:bounds.width, height:bounds.height, touchAction:'none', cursor:hand?'grab':display==='source'?'default':'crosshair' }}
            onClick={e => {
              if (!viewport.canPick()||display==='source') return;
              const rect = e.currentTarget.getBoundingClientRect();
              const x = visible.x+(e.clientX-rect.left)/scale, y = visible.y+(e.clientY-rect.top)/scale;
              if (display === 'schematic') { schematic.click({ x, y }); return; }
              if (display === 'plan') { if (elbow.picking) elbow.click({x,y},scale); else if (centerline.picking) centerline.click({x,y},scale); else plan.click({x,y}); return; }
              const ctx = e.currentTarget.getContext('2d');
              if (!ctx) return;
              ctx.save(); ctx.resetTransform(); ctx.setLineDash([]);
              let hit: SourceScenePath | null = null;
              for (let i=frame.current.length-1;i>=0;i--) {
                const { shape,path } = frame.current[i];
                ctx.lineWidth = Math.max(shape.strokeWidth, 4/scale);
                if ((shape.paintingOp.includes('fill') && ctx.isPointInPath(path,x,y,shape.paintingOp.includes('even-odd')?'evenodd':'nonzero')) || (shape.paintingOp.includes('stroke') && ctx.isPointInStroke(path,x,y))) { hit=shape; break; }
              }
              ctx.restore();
              void selectPath(hit);
            }} />
        </div>
      </div>
    </section>
  );
}
