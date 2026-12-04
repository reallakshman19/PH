import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { CadMoveAxis, CadNudgeStep } from '@/core/cad-geometry/cadPathDrag';
import { selectionBounds } from '@/core/cad-geometry/cadSelectionNavigation';
import { sceneIntersects, type SourceScenePath } from '@/core/cad-geometry/sourceScene';
import type { Point2D } from '@/core/cad-geometry/types';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { contentFromOcrPage } from '@/core/engineering-canvas/ocrCanvasBridge';
import { frameForRect,type CadContent } from '@/core/engineering-canvas/cadContent';
import { activeCadSheet,useStandaloneCad } from '@/core/engineering-canvas/standaloneDocument';
import { nativeControlPoints, modifyNativeControlPoint, materializeNativePath, type NativeControlPoint, type DraftKind } from '@/core/engineering-canvas/nativePaths';
import { worldToPathPoint } from '@/core/engineering-canvas/pathOperations';
import { transformPoint } from '@/core/cad-geometry/matrix';
import { transformNativePath } from '@/core/engineering-canvas/pathTransforms';
import type { CadPathEdit } from '@/core/cad-geometry/cadProjectCodec';
import { snapPathPoint } from '@/core/engineering-canvas/pathSnap';
import { NativePathScene } from '@/core/engineering-canvas/pathScene';
import { WeightedCache } from '@/core/engineering-canvas/weightedCache';
import { expandBounds } from '@/core/engineering-canvas/pathBounds';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';

import { useSchematicDraft } from './useSchematicDraft';
import { SchematicDraftControls } from './SchematicDraftControls';
import { drawSchematicOverlay } from './schematicOverlay';

import { useEngineeringData, saveSourceRegionCalibration } from '@/core/engineering-workspace/store';
import { isScaledPlanRegion, sameSourceRegionBasis } from '@/core/engineering-workspace/sourceRegions';
import { measureCadEntity } from '@/core/engineering-canvas/cadMeasurement';
import { computeRealWorldDistance, formatAreaLabel, type ScaleCalibration } from '@/core/annotations/calibration';
import { NativeEngineeringControls } from './NativeEngineeringControls';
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
import { useCadPathEditor } from './useCadPathEditor';
import { CadPathEditControls } from './CadPathEditControls';
import { useCadPathDrag } from './useCadPathDrag';
import { insidePlan } from '@/core/scaled-plan/planCalibration';


function buildPath(shape: Pick<SourceScenePath, 'subpaths'|'analytic'>, dx: number, dy: number) {
  const path = new Path2D();
  if(shape.analytic){
    const e=shape.analytic;
    path.ellipse(e.center.x+dx,e.center.y+dy,e.rx,e.ry,e.rotation,e.start,e.start+e.sweep,e.sweep<0);
    if(Math.abs(e.sweep)>=2*Math.PI-1e-12)path.closePath();
    return path;
  }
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

// Clip coordinates belong to the source page, not to a moved CAD entity.
const clipCache = new WeakMap<NonNullable<SourceScenePath['clips']>[number], Path2D>();
function clipPath(clip: NonNullable<SourceScenePath['clips']>[number]): Path2D {
  let path = clipCache.get(clip);
  if (!path) {
    path = buildPath(clip, 0, 0);
    clipCache.set(clip, path);
  }
  return path;
}
function applyStrokeState(ctx: CanvasRenderingContext2D, shape: SourceScenePath) {
  ctx.lineCap = shape.lineCap ?? 'butt';
  ctx.lineJoin = shape.lineJoin ?? 'miter';
  ctx.miterLimit = shape.miterLimit ?? 10;
  ctx.setLineDash(shape.dashArray ?? []);
  ctx.lineDashOffset = shape.dashPhase ?? 0;
}

const NO_EDITS = new Map<never, never>();
const NO_PATHS:SourceScenePath[]=[];
type CachedPath = { dx: number; dy: number; path: Path2D };
function cachedPath(cache:WeightedCache<SourceScenePath,CachedPath>,shape:SourceScenePath,dx:number,dy:number):Path2D{
  const prior=cache.get(shape);
  if(prior?.dx===dx&&prior.dy===dy)return prior.path;
  const path=buildPath(shape,dx,dy);
  const weight=4+shape.subpaths.reduce((n,s)=>n+s.operations.length*3,0);
  cache.set(shape,{dx,dy,path},weight);
  return path;
}
function prepareSurface(node:HTMLCanvasElement,ctx:CanvasRenderingContext2D,width:number,height:number){
  // Retain the backing store across frames. Resize only when physical dimensions change.
  const dpr=Math.min(2,window.devicePixelRatio||1,Math.sqrt(8_000_000/Math.max(1,width*height)));
  const w=Math.max(1,Math.ceil(width*dpr)),h=Math.max(1,Math.ceil(height*dpr));
  if(node.width!==w)node.width=w;
  if(node.height!==h)node.height=h;
  ctx.resetTransform();ctx.clearRect(0,0,w,h);
  return dpr;
}

function drawContent(ctx:CanvasRenderingContext2D,c:CadContent,dx:number,dy:number,images:ReadonlyMap<string,HTMLImageElement>){
  ctx.save();ctx.translate(dx,dy);ctx.transform(...c.matrix);
  ctx.beginPath();ctx.rect(0,0,c.width,c.height);ctx.clip();
  ctx.fillStyle='#111111';ctx.textBaseline='middle';
  const text=(value:string,x:number,y:number,w:number,h:number)=>{
    ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
    const lines=value.split(/\r?\n/),size=Math.max(.1,h/Math.max(1,lines.length)*.75);
    ctx.font=`${size}px sans-serif`;
    lines.forEach((line,i)=>ctx.fillText(line,x+w*.02,y+(i+.5)*h/lines.length,w*.96));ctx.restore();
  };
  if(c.kind==='text')text(c.text,0,0,c.width,c.height);
  else if(c.kind==='table'){
    ctx.strokeStyle='#555555';ctx.lineWidth=.5;
    for(const cell of c.cells){const r=cell.rect;ctx.strokeRect(r.x,r.y,r.width,r.height);text(cell.text,r.x,r.y,r.width,r.height);}
  }else{
    const image=images.get(c.png);
    if(image?.complete&&image.naturalWidth)ctx.drawImage(image,0,0,c.width,c.height);
    else{ctx.fillStyle='#eeeeee';ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle='#555555';text('Image',0,0,c.width,c.height);}
  }
  ctx.restore();
}

const NativeExtrusionPanel=lazy(()=>import('./NativeExtrusionPanel'));

export function SourceCadPreview({preview,onLocateSourcePath,readOnly=false}:{
  preview:SourceScenePreview;
  readOnly?:boolean;
  onLocateSourcePath?:(preview:SourceScenePreview,pathId:string)=>void;
}) {
  const { scene, reference, standalone } = preview;
  const showGrid=standalone?.grid??false,gridSnap=standalone?.snap??false;
  function updateGrid(grid:boolean,snap:boolean){
    const sheet=activeCadSheet();
    if(sheet&&sheet.id===standalone?.id)useStandaloneCad.setState({sheet:{...sheet,grid,snap:grid&&snap}});
  }
  const gridStep=72/25.4*5;
  const viewport=useSourceCadViewport(preview);
  const {display,setDisplay,layer,setLayer,zoom,hand,setHand,bounds,offset,host,scale,visible,extent}=viewport;
  const editor=useCadPathEditor(preview);
  const {selected,clearSelection}=editor;
  const corrected=useOcrStore(s=>s.correctedResult);
  const [imageRevision,setImageRevision]=useState(0);
  const images=useRef(new Map<string,HTMLImageElement>());
  const latestById=readOnly?NO_EDITS:editor.latestById;
  const editing=display==='overlay'||display==='paths';
  const [extrusionOpen,setExtrusionOpen]=useState(false);
  const [moveMode,setMoveMode]=useState(false);
  const [moveAxis,setMoveAxis]=useState<CadMoveAxis>('free');
  const [nudgeStep,setNudgeStep]=useState<CadNudgeStep>(4);
  const [snapMove,setSnapMove]=useState(false);
  const [drawKind,setDrawKind]=useState<DraftKind|null>(null);
  const [draftPoints,setDraftPoints]=useState<Point2D[]>([]);
  const [objectSnap,setObjectSnap]=useState(true);
  const [pointMode,setPointMode]=useState(false);
  const [pointGhost,setPointGhost]=useState<{handle:NativeControlPoint;before:CadPathEdit;world:Point2D}|null>(null);
  const pointDrag=useRef<{pointerId:number;handle:NativeControlPoint;before:CadPathEdit;start:Point2D;world:Point2D;node:HTMLCanvasElement}|null>(null);
  const suppressPointClick=useRef(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ghostCanvas=useRef<HTMLCanvasElement>(null);
  const interactionCanvas=useRef<HTMLCanvasElement>(null);
  const moveArmed=moveMode&&editing&&!hand&&Boolean(selected)&&editor.selectedIds.size===1&&!editor.current?.hidden;
  const { region } = scene;
  const ocrPage=corrected?.documentFingerprint===preview.owner.session.documentKey?corrected?.pages.find(p=>p.pageIndex===scene.pageNumber-1&&p.geometryProvenance==='pdf-user-space-v2'&&(!p.pageId||p.pageId===preview.owner.session.pageGraph?.pages[scene.pageNumber-1]?.pageId)):undefined;
  const importable=useMemo(()=>ocrPage&&preview.viewportTransform&&corrected?contentFromOcrPage(ocrPage,corrected.documentFingerprint,preview.viewportTransform,region):preview.nativeContent??[],[ocrPage,corrected,preview,region]);
  const schematic = useSchematicDraft(preview);
  const engineering=useEngineeringData();
  const savedRegion=engineering.regions?.find(r=>r.id===preview.sourceRegion?.id);
  const regionCurrent=Boolean(savedRegion&&preview.sourceRegion&&sameSourceRegionBasis(savedRegion,preview.sourceRegion));
  const scaledRegion=regionCurrent&&savedRegion&&isScaledPlanRegion(savedRegion)?savedRegion:undefined;
  const allowPlan=!preview.sourceRegion||Boolean(scaledRegion);
  const plan = usePlanCalibration(region,scaledRegion?{witnesses:scaledRegion.calibration}:undefined);
  const [measuring,setMeasuring]=useState(false);
  const [measurePoints,setMeasurePoints]=useState<Point2D[]>([]);
  const [saveScaleError,setSaveScaleError]=useState('');
  const calibration:ScaleCalibration|undefined=standalone?.calibration??(allowPlan&&plan.fit?{scaleRatio:plan.fit.scaleDenominator,unit:'mm',precision:1}:undefined);
  const measureScope=standalone?region:allowPlan?plan.box:null;
  const spanValue=calibration&&measureScope&&measurePoints.length===2&&measurePoints.every(p=>insidePlan(p,measureScope))
    ?computeRealWorldDistance(measurePoints[0],measurePoints[1],calibration):undefined;
  const savedCalibration=Boolean(scaledRegion?.calibration&&plan.a&&plan.b&&JSON.stringify(scaledRegion.calibration)===JSON.stringify([plan.a,plan.b]));
  function saveCalibration(){
    if(!scaledRegion||!plan.fit||!plan.a||!plan.b||plan.target)return;
    try{saveSourceRegionCalibration(preview.owner,scaledRegion,[plan.a,plan.b]);setSaveScaleError('');}
    catch(e){setSaveScaleError(e instanceof Error?e.message:'Unable to save calibration.');}
  }
  const {box:planBox,a:planA,b:planB,measurement:planMeasurement,first:planFirst} = plan;
  const centerline = useStraightCenterline(scene.paths,allowPlan?plan.fit:null,allowPlan?planBox:null);
  const centerlineAttempt = centerline.attempt;
  const elbow = useElbowReview(scene.paths,allowPlan?plan.fit:null,allowPlan?planBox:null);
  const elbowDraft = elbow.draft;
  const raster = useMemo(() => {
    const source = document.createElement('canvas');
    source.width = reference.width; source.height = reference.height;
    source.getContext('2d')?.putImageData(reference, 0, 0);
    return source;
  }, [reference]);
  const shown = useMemo(() => scene.paths.filter(p => !layer || p.layerName === layer), [scene.paths, layer]);
  const nativeScene = useMemo(() => new NativePathScene(scene.paths), [scene.paths]);
  const pathCache = useMemo(() => new WeightedCache<SourceScenePath,CachedPath>(65536,750000), []);
  const pickMiter = useMemo(() => scene.paths.reduce((max, shape) =>
    Math.max(max, (shape.lineJoin ?? 'miter') === 'miter' ? shape.miterLimit ?? 10 : 1), 1), [scene.paths]);
  const localPaths=readOnly?NO_PATHS:editor.nativePaths;
  useEffect(()=>{
    const wanted=new Set(localPaths.flatMap(p=>p.content?.kind==='image'?[p.content.png]:[]));
    for(const key of images.current.keys())if(!wanted.has(key))images.current.delete(key);
    const pending:HTMLImageElement[]=[];
    for(const key of wanted){
      let img=images.current.get(key);
      if(!img){img=new Image();images.current.set(key,img);img.src=key;}
      if(!img.complete){img.onload=()=>setImageRevision(n=>n+1);img.onerror=()=>setImageRevision(n=>n+1);pending.push(img);}
    }
    return ()=>{pending.forEach(img=>{img.onload=null;img.onerror=null;});};
  },[localPaths]);
  const localScene=useMemo(()=>new NativePathScene(localPaths),[localPaths]);
  const placedSource = useMemo(() => nativeScene.preparePlacements(latestById), [nativeScene, latestById]);
  const placedLocal = useMemo(() => localScene.preparePlacements(latestById), [localScene, latestById]);
  const selectedPath = editing && selected ? (shown.find(path=>path.id===selected) ??
    localPaths.find(path=>path.id===selected&&(!layer||path.layerName===layer))) : undefined;
  const selectedEntity = selectedPath ? (placedSource.get(selectedPath.id) ??
    placedLocal.get(selectedPath.id)) : undefined;
  const entityMeasurement=calibration&&measureScope&&selectedEntity&&editor.selectedIds.size===1?measureCadEntity(selectedEntity,measureScope,calibration):undefined;
  const selectedBounds = selectedEntity
    ? selectionBounds(selectedEntity.bounds,region,{x:0,y:0},selectedEntity.renderShape.strokeWidth)
    : null;
  function hitPath(x:number,y:number){
    const ctx=canvas.current?.getContext('2d');
    if(!ctx||!insidePlan({x,y},region))return null;
    ctx.save();ctx.resetTransform();ctx.setLineDash([]);
    let hit: { shape: SourceScenePath; renderShape: SourceScenePath; path: Path2D } | null = null;
    const target=expandBounds({x,y,width:0,height:0}, 2*Math.max(Math.SQRT2,pickMiter)/scale);
    const candidates = [...placedSource.query(target,layer),...placedLocal.query(target,layer)];
    for(let i=candidates.length-1;i>=0;i--){
      const entity=candidates[i],shape=entity.renderShape;
      const path=cachedPath(pathCache,shape,entity.dx,entity.dy);
      const item={shape:entity.shape,renderShape:shape,path};
      if (shape.clips?.some(clip => !ctx.isPointInPath(clipPath(clip), x, y, clip.rule))) continue;
      applyStrokeState(ctx, shape);
      ctx.lineWidth=Math.max(shape.strokeWidth,4/scale);
      if((shape.paintingOp.includes('fill')&&(shape.fillAlpha??1)>0&&ctx.isPointInPath(path,x,y,shape.paintingOp.includes('even-odd')?'evenodd':'nonzero'))
        ||(shape.paintingOp.includes('stroke')&&(shape.strokeAlpha??1)>0&&ctx.isPointInStroke(path,x,y))){
        hit=item;break;
      }
    }
    ctx.restore();
    return hit;
  }
  function pointerPoint(event:ReactPointerEvent<HTMLCanvasElement>){
    const rect=event.currentTarget.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
    return {page:{x:visible.x+x/scale,y:visible.y+y/scale},inViewport:x>=0&&y>=0&&x<rect.width&&y<rect.height};
  }
  const drag=useCadPathDrag(moveArmed,scale,visible.x,visible.y,{axis:moveAxis,snapStep:snapMove?nudgeStep:null},event=>{
    const p=pointerPoint(event),source=editor.captureMove(),hit=hitPath(p.page.x,p.page.y);
    return p.inViewport&&source&&hit?.shape.id===source.id
      ? {source,path:hit.path,strokeWidth:hit.renderShape.strokeWidth,pageStart:p.page}:null;
  },(event,projected)=>{
    const p=pointerPoint(event);
    return p.inViewport&&insidePlan(p.page,region)&&insidePlan(projected,region)&&insidePlan(projected,visible);
  },editor.commitMove);
  function cancelPointDrag(){
    const active=pointDrag.current;
    pointDrag.current=null;setPointGhost(null);
    if(active?.node.hasPointerCapture(active.pointerId))active.node.releasePointerCapture(active.pointerId);
  }
  function exitMove(){
    setMeasuring(false);setMeasurePoints([]);
    cancelPointDrag();setPointMode(false);
    drag.cancel();setMoveMode(false);setDrawKind(null);setDraftPoints([]);
  }
  const handles=pointMode&&editing&&!readOnly&&!hand&&editor.selectedIds.size===1&&editor.current?.native&&!editor.current.hidden
    ? nativeControlPoints(editor.current.native):[];
  function handleWorld(handle:NativeControlPoint,edit:CadPathEdit):Point2D{
    const p=edit.transform?transformPoint(handle.point,edit.transform):handle.point;
    return {x:p.x+edit.x,y:p.y+edit.y};
  }
  function startPointDrag(event:ReactPointerEvent<HTMLCanvasElement>):boolean{
    const before=editor.current;
    if(!pointMode||!before?.native||event.button!==0)return false;
    const p=pointerPoint(event).page;
    let nearest:NativeControlPoint|undefined, distance=8/scale;
    for(const h of handles){
      const q=handleWorld(h,before),d=Math.hypot(q.x-p.x,q.y-p.y);
      if(d<distance){nearest=h;distance=d;}
    }
    if(!nearest)return false;
    const world=handleWorld(nearest,before);
    pointDrag.current={pointerId:event.pointerId,handle:nearest,before,start:p,world,node:event.currentTarget};
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus();event.preventDefault();
    suppressPointClick.current=true;
    setPointGhost({handle:nearest,before,world});
    return true;
  }
  function updatePointDrag(event:ReactPointerEvent<HTMLCanvasElement>,finish=false):boolean{
    const active=pointDrag.current;
    if(!active||active.pointerId!==event.pointerId)return false;
    const p=pointerPoint(event);
    const initial=handleWorld(active.handle,active.before);
    const world={x:initial.x+p.page.x-active.start.x,y:initial.y+p.page.y-active.start.y};
    active.world=world;
    if(finish){
      cancelPointDrag();
      if(p.inViewport&&insidePlan(world,region)&&Math.hypot(p.page.x-active.start.x,p.page.y-active.start.y)>1/scale){
        try{editor.modifyPoint(active.handle,worldToPathPoint(world,active.before.x,active.before.y,active.before.transform),active.before);}
        catch(e){editor.report(e);}
      }
    }else setPointGhost({handle:active.handle,before:active.before,world});
    event.preventDefault();return true;
  }
  function importReferenceCrop(){
    try{
      if(!preview.fullPageReference||!preview.owner.session.documentKey)throw Error('Full-page reference is unavailable.');
      const sx=reference.width/scene.width,sy=reference.height/scene.height;
      const crop=document.createElement('canvas');crop.width=Math.max(1,Math.round(region.width*sx));crop.height=Math.max(1,Math.round(region.height*sy));
      const ctx=crop.getContext('2d');if(!ctx)throw Error('Image resource unavailable.');
      ctx.drawImage(raster,region.x*sx,region.y*sy,region.width*sx,region.height*sy,0,0,crop.width,crop.height);
      void editor.importContent([{...frameForRect(region),kind:'image',png:crop.toDataURL('image/png'),source:{documentFingerprint:preview.owner.session.documentKey,pageNumber:scene.pageNumber,targetId:JSON.stringify(region),kind:'reference-crop'}}]);
    }catch(e){editor.report(e);}
  }
  function finishDraft(kind:DraftKind,points:Point2D[]){
    if(!readOnly)void editor.draw(kind,points,layer||undefined);
    setDraftPoints([]);setDrawKind(null);
  }
  function drawingPoint(p:Point2D):Point2D {
    const gridPoint=()=>showGrid&&gridSnap?{x:Math.max(region.x,Math.min(region.x+region.width,Math.round(p.x/gridStep)*gridStep)),y:Math.max(region.y,Math.min(region.y+region.height,Math.round(p.y/gridStep)*gridStep))}:p;
    if(!objectSnap)return gridPoint();
    const tolerance=8/scale, target=expandBounds({x:p.x,y:p.y,width:0,height:0},tolerance);
    const ctx=canvas.current?.getContext('2d');
    if(!ctx)return p;
    ctx.save();ctx.resetTransform();
    try{
      const result=snapPathPoint(p,tolerance,[...placedSource.query(target,layer),
        ...placedLocal.query(target,layer)],(entity,point)=>
          insidePlan(point,region)&&!(entity.renderShape.clips?.some(clip=>!ctx.isPointInPath(clipPath(clip),point.x,point.y,clip.rule))),draftPoints.at(-1));
      return result?.point??gridPoint();
    }finally{ctx.restore();}
  }
  const ghost=drag.ghost;
  useLayoutEffect(()=>{
    const node=ghostCanvas.current,ctx=node?.getContext('2d');
    if(!node||!ctx||!ghost)return;
    const dpr=prepareSurface(node,ctx,bounds.width,bounds.height);
    ctx.save();
    ctx.setTransform(scale*dpr,0,0,scale*dpr,-visible.x*scale*dpr,-visible.y*scale*dpr);
    ctx.beginPath();ctx.rect(region.x,region.y,region.width,region.height);ctx.clip();
    ctx.translate(ghost.dx,ghost.dy);
    ctx.strokeStyle='#0284c7';ctx.lineWidth=Math.max(2/scale,ghost.strokeWidth);
    ctx.setLineDash([4/scale,3/scale]);ctx.stroke(ghost.path);ctx.restore();
  },[ghost,bounds,scale,visible,region]);
  useLayoutEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext('2d');
    if (!node || !ctx || bounds.width <= 0 || bounds.height <= 0) return;
    const dpr=prepareSurface(node,ctx,bounds.width,bounds.height);
    ctx.setTransform(scale*dpr, 0, 0, scale*dpr, -visible.x*scale*dpr, -visible.y*scale*dpr);
    ctx.fillStyle = '#fff';
    ctx.fillRect(visible.x, visible.y, visible.width, visible.height);
    ctx.save();
    ctx.beginPath(); ctx.rect(extent.x, extent.y, extent.width, extent.height); ctx.clip();
    if(standalone&&showGrid){
      ctx.save();ctx.beginPath();ctx.rect(region.x,region.y,region.width,region.height);ctx.clip();
      const step=gridStep*Math.max(1,Math.ceil(6/(gridStep*scale)));
      ctx.strokeStyle='#dbe4ed';ctx.lineWidth=.7/scale;ctx.beginPath();
      for(let x=Math.ceil(Math.max(region.x,visible.x)/step)*step;x<=Math.min(region.x+region.width,visible.x+visible.width);x+=step){ctx.moveTo(x,region.y);ctx.lineTo(x,region.y+region.height);}
      for(let y=Math.ceil(Math.max(region.y,visible.y)/step)*step;y<=Math.min(region.y+region.height,visible.y+visible.height);y+=step){ctx.moveTo(region.x,y);ctx.lineTo(region.x+region.width,y);}
      ctx.stroke();ctx.restore();
    }
    if (!standalone&&display !== 'paths') {
      ctx.globalAlpha = display === 'overlay' ? 0.38 : (display === 'schematic' || display === 'plan') ? 0.65 : 1;
      if (raster.width && raster.height) ctx.drawImage(raster, 0, 0, scene.width, scene.height);
      ctx.globalAlpha = 1;
    }
    if(viewport.mode==='page'&&extent!==region){
      ctx.setLineDash([5/scale,3/scale]);ctx.strokeStyle='#0369a1';ctx.lineWidth=1.5/scale;
      ctx.strokeRect(region.x,region.y,region.width,region.height);ctx.setLineDash([]);
    }
    ctx.beginPath();ctx.rect(region.x,region.y,region.width,region.height);ctx.clip();
    if (display === 'schematic') drawSchematicOverlay(ctx, schematic.graph, scale, schematic.trace);
    if (display === 'plan' && allowPlan) {
      drawPlanCalibration(ctx, {box:planBox,a:planA,b:planB,measurement:planMeasurement,first:planFirst}, scale);
      drawStraightCenterline(ctx,centerlineAttempt,scale);
      drawElbowReview(ctx,elbowDraft,scale);
    }
    const query=expandBounds(visible,2/scale);
    if (display === 'paths' || display === 'overlay') for (const entity of [
      ...placedSource.query(query,layer),...placedLocal.query(query,layer)]) {
      const { renderShape:shape, dx, dy, bounds: box } = entity;
      if (!sceneIntersects(expandBounds(region, 2/scale), box)) continue;
      const path = cachedPath(pathCache, shape, dx, dy);
      ctx.save();
      for (const clip of shape.clips ?? []) ctx.clip(clipPath(clip), clip.rule);
      if(shape.content){
        drawContent(ctx,shape.content,dx,dy,images.current);
        if(editor.selectedIds.has(shape.id)){ctx.strokeStyle='#be123c';ctx.lineWidth=1.5/scale;ctx.stroke(path);}
        ctx.restore();continue;
      }
      const op = shape.paintingOp;
      const color = editor.selectedIds.has(shape.id) ? '#be123c' : display === 'overlay' ? '#0369a1' : undefined;
      if (op.includes('fill')) {
        ctx.globalAlpha = shape.fillAlpha ?? 1;
        ctx.fillStyle = color ?? shape.fillColor ?? '#111';
        ctx.fill(path, op.includes('even-odd') ? 'evenodd' : 'nonzero');
      }
      if (op.includes('stroke') || editor.selectedIds.has(shape.id)) {
        ctx.strokeStyle = color ?? shape.strokeColor ?? '#111';
        ctx.lineWidth = editor.selectedIds.has(shape.id) ? Math.max(2/scale, shape.strokeWidth) : Math.max(.2/scale, shape.strokeWidth);
        ctx.globalAlpha = editor.selectedIds.has(shape.id) ? 1 : shape.strokeAlpha ?? 1;
        applyStrokeState(ctx, shape);
        ctx.stroke(path);
      }
      ctx.restore();
    }
    ctx.restore();
  }, [bounds, scale, visible, region, extent, viewport.mode, display, raster, scene.width, scene.height, placedSource, placedLocal, pathCache, layer, selected, editor.selectedIds, standalone,showGrid,gridStep,imageRevision, allowPlan, schematic.graph, schematic.trace, planBox, planA, planB, planMeasurement, planFirst, centerlineAttempt, elbowDraft]);
  // Pointer-move previews draw only the small interaction layer, not the complete scene.
  useLayoutEffect(()=>{
    const node=interactionCanvas.current,ctx=node?.getContext('2d');
    if(!node||!ctx||bounds.width<=0||bounds.height<=0)return;
    const dpr=prepareSurface(node,ctx,bounds.width,bounds.height);
    ctx.save();
    ctx.setTransform(scale*dpr,0,0,scale*dpr,-visible.x*scale*dpr,-visible.y*scale*dpr);
    ctx.beginPath();ctx.rect(region.x,region.y,region.width,region.height);ctx.clip();
    if(handles.length&&editor.current){
      ctx.save();ctx.setLineDash([]);ctx.lineWidth=1/scale;
      for(const handle of handles){
        const p=handleWorld(handle,editor.current);
        ctx.fillStyle=handle.slot==='p1'||handle.slot==='p2'?'#f59e0b':'#ffffff';
        ctx.strokeStyle='#0369a1';ctx.beginPath();ctx.rect(p.x-3/scale,p.y-3/scale,6/scale,6/scale);ctx.fill();ctx.stroke();
      }
      if(pointGhost?.before.native){
        try{
          const {before,world,handle}=pointGhost;
          const local=worldToPathPoint(world,before.x,before.y,before.transform);
          const native=modifyNativeControlPoint(before.native!,handle,local);
          let shape=materializeNativePath(before.pathId,native);
          if(before.transform)shape=transformNativePath(shape,before.transform);
          ctx.strokeStyle='#0284c7';ctx.setLineDash([4/scale,3/scale]);
          ctx.stroke(buildPath(shape,before.x,before.y));
        }catch{/* Keep the last committed path visible on invalid preview coordinates. */}
      }
      ctx.restore();
    }
    if(editing&&measurePoints.length){
      ctx.save();ctx.strokeStyle='#047857';ctx.fillStyle='#047857';ctx.lineWidth=1.5/scale;
      for(const p of measurePoints){ctx.beginPath();ctx.arc(p.x,p.y,3/scale,0,Math.PI*2);ctx.fill();}
      if(measurePoints.length===2){ctx.beginPath();ctx.moveTo(measurePoints[0].x,measurePoints[0].y);ctx.lineTo(measurePoints[1].x,measurePoints[1].y);ctx.stroke();}
      ctx.restore();
    }
    if(editing&&draftPoints.length){
      ctx.save();ctx.strokeStyle='#0284c7';ctx.fillStyle='#0284c7';ctx.lineWidth=1.5/scale;
      ctx.beginPath();ctx.moveTo(draftPoints[0].x,draftPoints[0].y);
      for(const p of draftPoints.slice(1))ctx.lineTo(p.x,p.y);
      ctx.stroke();
      for(const p of draftPoints){ctx.beginPath();ctx.arc(p.x,p.y,3/scale,0,Math.PI*2);ctx.fill();}
      ctx.restore();
    }
    ctx.restore();
  });
  const isRegion = region.x > 0 || region.y > 0 || region.width < scene.width || region.height < scene.height;
  return (
    <section className="relative flex min-h-0 flex-1 flex-col" data-testid="source-cad-preview"
      onKeyDown={event=>{
        if(event.key!=='Escape')return;
        if(drawKind||moveMode||pointMode||measuring||measurePoints.length)exitMove();
        else if(viewport.cancelGesture()) { /* stay in this view */ }
        else if(display==='schematic'&&schematic.tool!=='idle')schematic.cancel();
        else if(display==='plan'&&elbow.picking)elbow.clear();
        else if(display==='plan'&&centerline.picking)centerline.cancel();
        else if(display==='plan'&&plan.target)plan.cancel();
        else if(hand)setHand(false);
        else if(editing&&selected)clearSelection();
        else return;
        event.preventDefault();event.stopPropagation();
      }}>
      <div className="max-h-[52%] shrink-0 space-y-1 overflow-auto border-b border-slate-300 bg-white p-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
        <div data-testid="source-cad-count" className="font-medium">{standalone?'Drawing':`Page ${scene.pageNumber}${isRegion?' region':''}`}: {shown.length.toLocaleString('en-US')} source {shown.length === 1 ? 'path' : 'paths'}{localPaths.length>0&&<> · {localPaths.length} native CAD entities</>}</div>
        {!standalone&&<div data-testid="source-cad-receipt">No 2,500-object cutoff. {scene.outside.toLocaleString('en-US')} outside selection; {(scene.paths.length-shown.length).toLocaleString('en-US')} excluded by layer filter. {readOnly ? 'PDF reference includes native artwork. ' : 'PDF reference shows page content (not annotations). '}{scene.crossing !== undefined && <>{scene.crossing.toLocaleString('en-US')} crossing boundary and withheld. </>} Text, images and complex compositing remain available in the PDF reference; vector paths retain supported source clips. Path overlay is approximate ({scene.imageOps} image, {scene.clipOps} clip operations on page).</div>}
        <div data-testid="source-cad-project-count">{latestById.size} CAD {latestById.size === 1 ? 'edit' : 'edits'} in this view. {standalone?'Native drawing entities.':'PDF and Pipe Runs are unchanged.'}</div>
        {!!preview.withheldEdits && <div role="status">{preview.withheldEdits} saved CAD edits did not match a source path and were not applied.</div>}
        {editor.error && <div role="alert">{editor.error}</div>}
        <div className="flex flex-wrap items-center gap-2">
          {([['source','PDF reference'],['overlay','Overlay'],['paths','Paths only'],['schematic','Schematic'],['plan','Scaled Plan']] as const).filter(([key])=>standalone?key==='paths':(key!=='plan'||allowPlan)&&(!readOnly || (key!=='schematic' && key!=='plan'))).map(([key,label]) =>
            <button className="rounded border px-2 py-1 aria-pressed:bg-sky-100 aria-pressed:text-slate-900" type="button" key={key} aria-pressed={display===key} onClick={() => { exitMove(); setDisplay(key); if (key==='source' || key==='schematic' || key==='plan') clearSelection(); if (key!=='schematic') schematic.cancel(); if (key!=='plan') plan.cancel(); }}>{label}</button>)}
          {display !== 'schematic' && display !== 'plan' && !!scene.layers.length && <select aria-label="CAD preview layer" value={layer} onChange={e => { exitMove(); setLayer(e.target.value); clearSelection(); setDisplay('overlay'); }}>
            <option value="">All layers</option>{scene.layers.map(name => <option key={name}>{name}</option>)}
          </select>}
          {!readOnly && <button type="button" className="rounded border px-2 py-1 font-semibold" onClick={()=>{
            exitMove();if(!editing)setDisplay('paths');
            setHand(false);schematic.cancel();plan.cancel();if(centerline.picking)centerline.cancel();if(elbow.picking)elbow.clear();
          }}>Edit paths</button>}
        </div>
        <div role="toolbar" aria-label="2D Canvas navigation" className="flex flex-wrap items-center gap-1.5">
          <button type="button" className="inline-flex min-h-7 items-center gap-1 rounded border px-1.5 aria-pressed:bg-sky-100 aria-pressed:text-slate-900" onClick={()=>{exitMove();setHand(false);}} aria-pressed={!hand&&!moveArmed}><MousePointer2 size={14} aria-hidden="true" />Select</button>
          <button type="button" className="inline-flex min-h-7 items-center gap-1 rounded border px-1.5 aria-pressed:bg-sky-100 aria-pressed:text-slate-900" onClick={()=>{exitMove();setHand(true);}} aria-pressed={hand}><Hand size={14} aria-hidden="true" />Pan</button>
          <button type="button" className="rounded border p-1 disabled:opacity-40" aria-label="Zoom out" disabled={zoom<=1} onClick={()=>viewport.zoomTo(zoom/1.5)}><ZoomOut size={16} aria-hidden="true" /></button>
          <button type="button" className="rounded border p-1 disabled:opacity-40" aria-label="Zoom in" disabled={zoom>=8} onClick={()=>viewport.zoomTo(zoom*1.5)}><ZoomIn size={16} aria-hidden="true" /></button>
          <label>Zoom <select aria-label="CAD preview zoom" value={zoom} onChange={e=>viewport.zoomTo(Number(e.target.value))}>
            <option value={1}>Fit</option><option value={2}>2×</option><option value={4}>4×</option>
            {![1,2,4].includes(zoom)&&<option value={zoom}>{Math.round(zoom*100)}%</option>}
          </select></label>
          <button type="button" className="rounded border px-1.5 py-1" onClick={()=>viewport.fit('page')}>Fit Page</button>
          {isRegion&&<button type="button" className="rounded border px-1.5 py-1" onClick={()=>viewport.fit('region')}>Fit Region</button>}
          {editing&&<>
            <button type="button" className="rounded border px-1.5 py-1 disabled:opacity-40"
              disabled={!selectedBounds} title="Fit the visible portion of the selected path"
              onClick={()=>{if(selectedBounds){exitMove();viewport.cancelGesture();viewport.fitSelection(selectedBounds);}}}>Fit Selection</button>
            {onLocateSourcePath&&<button type="button" className="rounded border px-1.5 py-1 disabled:opacity-40"
              disabled={!selectedPath||Boolean(editor.current?.native)} title="Show where this path came from in the PDF"
              onClick={()=>{if(selectedPath){exitMove();onLocateSourcePath(preview,selectedPath.id);}}}>Locate on PDF</button>}
          </>}
        </div>
        {!readOnly&&editing&&<div role="toolbar" aria-label="Native CAD drawing" className="flex flex-wrap items-center gap-1.5">
          {(['line','polyline','rectangle','circle','ellipse','arc'] as const).map(kind=><button key={kind} type="button"
            className="rounded border px-1.5 py-1 capitalize aria-pressed:bg-sky-100 aria-pressed:text-slate-900"
            aria-pressed={drawKind===kind} onClick={()=>{exitMove();setHand(false);clearSelection();setDrawKind(kind);}}>{kind}</button>)}
          <button type="button" className="rounded border px-1.5 py-1 aria-pressed:bg-sky-100 aria-pressed:text-slate-900" disabled={!editor.current?.native||Boolean(editor.current.native.content)||editor.current.hidden||editor.selectedIds.size!==1} aria-pressed={pointMode} onClick={()=>{const next=!pointMode;exitMove();setHand(false);setPointMode(next);}}>Edit vertices</button>
          {pointMode&&editor.current?.native?.analytic&&<span>Dragging a handle converts the analytic curve to a free Bézier path.</span>}
          {!standalone&&<><button type="button" className="rounded border px-1.5 py-1" disabled={!importable.length} onClick={()=>{exitMove();void editor.importContent(importable);}}>Import existing text / tables ({importable.length})</button>{preview.fullPageReference&&<button type="button" className="rounded border px-1.5 py-1" onClick={()=>{exitMove();importReferenceCrop();}}>Import reference crop as image</button>}</>}
          {standalone&&<><label className="inline-flex items-center gap-1"><input type="checkbox" checked={showGrid} onChange={e=>updateGrid(e.currentTarget.checked,gridSnap)}/>5 mm grid</label><label className="inline-flex items-center gap-1"><input type="checkbox" checked={showGrid&&gridSnap} disabled={!showGrid} onChange={e=>updateGrid(showGrid,e.currentTarget.checked)}/>Grid snap</label></>}
          <label className="inline-flex items-center gap-1"><input type="checkbox" checked={objectSnap} onChange={e=>setObjectSnap(e.currentTarget.checked)}/>Object snap</label>
          {calibration&&measureScope&&<button type="button" className="rounded border px-1.5 py-1" aria-pressed={measuring} onClick={()=>{exitMove();setHand(false);setMeasuring(true);}}>Measure distance</button>}
          {measuring&&<span role="status">Pick two points in the calibrated area ({measurePoints.length}/2).</span>}
          {spanValue!==undefined&&calibration&&<span data-testid="cad-measured-distance">{spanValue.toFixed(calibration.precision)} {calibration.unit}</span>}
          {drawKind&&<span role="status">{drawKind==='polyline'?`${draftPoints.length} points · click to add`:drawKind==='arc'?['Pick arc center','Pick arc start / radius','Pick end direction'][draftPoints.length]:draftPoints.length?'Pick second point':'Pick first point (center for circle/ellipse)'}</span>}
          {drawKind==='polyline'&&<button type="button" className="rounded border px-1.5 py-1" disabled={draftPoints.length<2}
            onClick={()=>finishDraft('polyline',draftPoints)}>Finish polyline</button>}
          {drawKind&&<button type="button" className="rounded border px-1.5 py-1" onClick={exitMove}>Cancel drawing</button>}
        </div>}
        {editing&&calibration&&measureScope&&<div data-testid="cad-measurement" className="flex flex-wrap gap-2">
          <span>{standalone?'Declared sheet scale':savedCalibration?'Saved region calibration':'Session calibration'} 1:{calibration.scaleRatio.toFixed(2)}</span>
          {entityMeasurement?.length!==undefined&&<span>Path length: {entityMeasurement.length.toFixed(calibration.precision)} {calibration.unit}</span>}
          {entityMeasurement?.area!==undefined&&<span>{entityMeasurement.kind==='straight-path'?'Polygon shoelace area':'Area'}: {formatAreaLabel(entityMeasurement.area,calibration.unit,calibration.precision)}</span>}
          {selectedEntity&&!entityMeasurement&&<span>Selected geometry has no supported complete measurement in this area.</span>}
        </div>}
        {!readOnly&&editing&&selectedEntity&&editor.selectedIds.size===1&&<button type="button" className="rounded border px-2 py-1" onClick={()=>{exitMove();setExtrusionOpen(true);}}>Extrude selected profile in 3D</button>}
        {!readOnly&&editing&&<CadPathEditControls editor={editor}
          moveArmed={moveArmed} onToggleMove={()=>{if(moveArmed)exitMove();else{exitMove();setHand(false);setMoveMode(true);}}}
          axis={moveAxis} onAxisChange={setMoveAxis} nudgeStep={nudgeStep} onNudgeStepChange={setNudgeStep}
          snapMove={snapMove} onSnapMoveChange={setSnapMove} onEditAction={exitMove} />}
        {!readOnly&&!standalone&&editing&&editor.selectedIds.size>0&&<NativeEngineeringControls preview={preview} region={regionCurrent?savedRegion:undefined}
          entities={[...editor.selectedIds].flatMap(id=>{const e=placedSource.get(id)??placedLocal.get(id);return e&&(!layer||e.shape.layerName===layer)?[e]:[];})} onEditAction={exitMove}/>}
        {display === 'schematic' && <SchematicDraftControls draft={schematic} />}
        {display === 'plan' && !allowPlan&&<div role="status">This source region no longer has a scaled-plan basis. Return to Source Regions to refresh it.</div>}
        {display === 'plan' && allowPlan&&<>
          <PlanCalibrationControls plan={{...plan,start:next=>{centerline.cancel();elbow.clear();plan.start(next);}}} onSave={scaledRegion?saveCalibration:undefined} saved={savedCalibration}/>
          {saveScaleError&&<div role="alert">{saveScaleError}</div>}
          <StraightCenterlineControls centerline={centerline} enabled={Boolean(plan.fit&&planBox)} onBegin={()=>{plan.cancel();elbow.clear();centerline.begin();}} />
          <ElbowReviewControls review={elbow} enabled={Boolean(plan.fit&&planBox)} onBegin={()=>{plan.cancel();if(centerline.picking)centerline.cancel();elbow.begin();}} />
        </>}
      </div>
      <div ref={host} data-testid="source-cad-viewport" className="min-h-0 flex-1 overflow-auto bg-white [scrollbar-gutter:stable]" onScroll={viewport.syncScroll}>
        <div style={{ position: 'relative', width: Math.max(bounds.width,extent.width*scale), height: Math.max(bounds.height,extent.height*scale) }}>
          <canvas ref={canvas} data-testid="source-cad-canvas" aria-label={standalone?"Native CAD drawing":"Source-linked PDF CAD preview"} role="img" tabIndex={0} className="focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-600"
            {...(moveArmed?drag.handlers:viewport.handlers)}
            onPointerDown={event=>{
              suppressPointClick.current=false;
              if(startPointDrag(event))return;
              if(moveArmed)drag.handlers.onPointerDown(event);
              else{drag.allowNextPick();viewport.handlers.onPointerDown(event);}
            }}
            onPointerMove={event=>{if(!updatePointDrag(event))(moveArmed?drag.handlers:viewport.handlers).onPointerMove(event);}}
            onPointerUp={event=>{if(!updatePointDrag(event,true))(moveArmed?drag.handlers:viewport.handlers).onPointerUp(event);}}
            onPointerCancel={event=>{if(pointDrag.current)cancelPointDrag();else (moveArmed?drag.handlers:viewport.handlers).onPointerCancel(event);}}
            onLostPointerCapture={event=>{if(pointDrag.current)cancelPointDrag();else (moveArmed?drag.handlers:viewport.handlers).onLostPointerCapture?.(event);}}
            style={{ position:'absolute', left:offset.x, top:offset.y, width:bounds.width, height:bounds.height, touchAction:'none', cursor:ghost?'grabbing':moveArmed?'move':hand?'grab':display==='source'?'default':'crosshair' }}
            onClick={e => {
              if(suppressPointClick.current){suppressPointClick.current=false;return;}
              if (moveArmed||!drag.canPick()||!viewport.canPick()||display==='source') return;
              const rect = e.currentTarget.getBoundingClientRect();
              const x = visible.x+(e.clientX-rect.left)/scale, y = visible.y+(e.clientY-rect.top)/scale;
              if (display === 'schematic') { schematic.click(drawingPoint({x,y})); return; }
              if (display === 'plan') { if(!allowPlan)return; if (elbow.picking) elbow.click({x,y},scale); else if (centerline.picking) centerline.click({x,y},scale); else plan.click(plan.target==='area'?{x,y}:drawingPoint({x,y})); return; }
              if(!readOnly&&measuring&&editing&&calibration&&measureScope){
                const p=drawingPoint({x,y});
                if(!insidePlan(p,measureScope)){editor.report(new Error('Pick inside the calibrated area.'));return;}
                const next=[...measurePoints,p];setMeasurePoints(next);
                if(next.length===2)setMeasuring(false);
                return;
              }
              if(!readOnly&&drawKind&&editing&&insidePlan({x,y},region)){
                const points=[...draftPoints,drawingPoint({x,y})];
                if(drawKind!=='polyline'&&points.length===(drawKind==='arc'?3:2))finishDraft(drawKind,points);
                else setDraftPoints(points);
                return;
              }
              void editor.selectPath(hitPath(x,y)?.shape??null,e.shiftKey||e.ctrlKey||e.metaKey);
            }} />
          {(handles.length>0||draftPoints.length>0||pointGhost||measurePoints.length>0)&&<canvas ref={interactionCanvas} aria-hidden="true" className="pointer-events-none absolute" style={{left:offset.x,top:offset.y,width:bounds.width,height:bounds.height}}/>}
          {ghost&&<canvas ref={ghostCanvas} data-testid="cad-move-ghost" aria-hidden="true"
            className="pointer-events-none absolute" style={{left:offset.x,top:offset.y,width:bounds.width,height:bounds.height}} />}
        </div>
      </div>
      {extrusionOpen&&selectedEntity&&!readOnly&&editing&&<Suspense fallback={<div className="absolute inset-0 z-20 bg-white p-3">Loading existing 3D workspace… <button type="button" onClick={()=>setExtrusionOpen(false)}>Back</button></div>}>
        <NativeExtrusionPanel entity={selectedEntity} region={region} onClose={()=>setExtrusionOpen(false)}/>
      </Suspense>}
    </section>
  );
}
