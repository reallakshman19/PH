import type {CadHarvestedPath,Point2D} from '../cad-geometry/types';
import {transformPoint} from '../cad-geometry/matrix';
import {pathSegments} from '../engineering-canvas/curveIntersections';
import {pathGeometryBounds,pathPaintBounds} from '../engineering-canvas/pathBounds';
import type {AcquiredRegion,Box,RegionProfile} from './contracts';
import {activeExclusionRects,boxesOverlap,dist,dot,pointAt,sliceCurveFraction,sourceClipMayAffectPath,sub} from './geometry';

export interface PipeSectionOutline {
  sourcePathId:string;
  subpathIndex:number;
  center:Point2D;
  radiusPt:number;
  radialErrorBoundPt:number;
  curveBasis:'analytic'|'cubic-loop';
}
export interface PipeSectionCandidate {
  id:string;
  center:Point2D;
  outer:PipeSectionOutline;
  inner:PipeSectionOutline;
  provenance:'native-vector-concentric-outlines';
}
export interface PipeSectionDiagnostic {
  code:'no-native-section-outlines'|'outline-not-closed'|'outline-not-circular'|'clip-or-crop-uncertain'|
    'single-outline'|'non-concentric-outlines'|'ambiguous-outlines'|'competing-symbol-evidence';
  sourcePathIds:readonly string[];
}
export interface PipeSectionRecognition {
  /** Supported refers solely to geometry in the caller-confirmed section crop. */
  status:'supported'|'unresolved';
  candidates:PipeSectionCandidate[];
  diagnostics:PipeSectionDiagnostic[];
}

type Circle={outline:PipeSectionOutline;strokeWidth:number;layer?:string};
type ShapeRead={outline:PipeSectionOutline}|{code:'outline-not-closed'|'outline-not-circular'};
const tau=2*Math.PI;
const cross=(a:Point2D,b:Point2D)=>a.x*b.y-a.y*b.x;
const circleBand=(radius:number)=>Math.max(.015,Math.min(.2,radius*.0075));
const symbolLayer=(layer?:string)=>!!layer&&/(?:^|[ ._/-])(?:instrument|instrumentation|signal|electrical|symbol|legend|dimension|callout)(?:$|[ ._/-])/i.test(layer);
const outlineKey=(outline:PipeSectionOutline)=>JSON.stringify([outline.sourcePathId,outline.subpathIndex]);
const insideBox=(a:Box,b:Box)=>a.x>b.x&&a.y>b.y&&a.x+a.width<b.x+b.width&&a.y+a.height<b.y+b.height;

function readOutline(path:CadHarvestedPath,index:number):ShapeRead{
  if(path.analytic){
    const e=path.analytic,radius=(e.rx+e.ry)/2,error=Math.abs(e.rx-e.ry)/2;
    if(![e.center.x,e.center.y,e.rx,e.ry,e.rotation,e.start,e.sweep].every(Number.isFinite)||e.rx<=0||e.ry<=0)
      return {code:'outline-not-circular'};
    if(Math.abs(Math.abs(e.sweep)-tau)>1e-6)return {code:'outline-not-closed'};
    if(radius<.6||error>circleBand(radius))return {code:'outline-not-circular'};
    return {outline:{sourcePathId:path.id,subpathIndex:index,center:e.center,radiusPt:radius,radialErrorBoundPt:error,curveBasis:'analytic'}};
  }

  const source=path.subpaths[index];
  const segments=pathSegments({subpaths:[source]}).filter(s=>s.kind!=='line'||dist(s.line.a,s.line.b)>1e-8);
  if(!segments.length||dist(pointAt(segments[0],0),pointAt(segments[segments.length-1],1))>1e-7)
    return {code:'outline-not-closed'};
  if(segments.some(s=>s.kind!=='cubic')||segments.length<2||segments.length>128)
    return {code:'outline-not-circular'};
  const bounds=pathGeometryBounds({subpaths:[source]});
  if(!bounds)return {code:'outline-not-circular'};
  const radius=(bounds.width+bounds.height)/4;
  if(radius<.6||Math.abs(bounds.width-bounds.height)/4>circleBand(radius))return {code:'outline-not-circular'};
  const center={x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2};

  // Bounding the exact Bézier sub-curves' control hulls proves radial containment
  // continuously, unlike a sampled-only circle fit.
  let lo=Infinity,hi=0,sweep=0,sense=0;
  const steps=Math.min(128,Math.max(16,Math.ceil(Math.sqrt(radius/120))*16));
  for(const segment of segments){
    for(let i=0;i<steps;i++){
      const subarc=sliceCurveFraction(segment,i/steps,(i+1)/steps);
      if(subarc.kind!=='cubic')return {code:'outline-not-circular'};
      const samples=[subarc.cubic.p0,subarc.cubic.p1,subarc.cubic.p2,subarc.cubic.p3].map(q=>sub(q,center));
      const mid=sub(pointAt(subarc,.5),center),length=Math.hypot(mid.x,mid.y);
      if(!Number.isFinite(length)||length<=0)return {code:'outline-not-circular'};
      const radial={x:mid.x/length,y:mid.y/length};
      for(const q of samples){
        lo=Math.min(lo,dot(radial,q));hi=Math.max(hi,Math.hypot(q.x,q.y));
      }
      const angle=samples.map(q=>Math.atan2(cross(radial,q),dot(radial,q)));
      const change=angle[3]-angle[0],stepSense=Math.sign(change);
      if(Math.abs(change)<1e-9||sense&&stepSense!==sense||
        angle.slice(1).some((a,j)=>(a-angle[j])*stepSense< -1e-8))return {code:'outline-not-circular'};
      sense=stepSense;sweep+=change;
    }
  }
  const error=Math.max(radius-lo,hi-radius);
  if(!Number.isFinite(error)||error>circleBand(radius)||Math.abs(Math.abs(sweep)-tau)>1e-5)
    return {code:'outline-not-circular'};
  return {outline:{sourcePathId:path.id,subpathIndex:index,center,radiusPt:radius,radialErrorBoundPt:error,curveBasis:'cubic-loop'}};
}

function isCurvePath(path:CadHarvestedPath):boolean{
  return Boolean(path.analytic||path.subpaths.some(s=>s.operations.some(o=>o.type==='curve')));
}

/**
 * Observe section geometry only. The caller must first establish that the crop
 * is a pipe cut: unlabeled instrument rings and a pipe section can share the
 * same geometry. Never infer a catalog bore, material or physical dimensions.
 */
export function recognizePipeSections(acquired:AcquiredRegion,profile:RegionProfile):PipeSectionRecognition{
  const eligible=acquired.paths.filter(path=>!path.content&&path.paintingOp==='stroke'&&
    !path.dashArray?.some(d=>d>0)&&(path.strokeAlpha??1)>.95&&(!profile.layers||profile.layers.includes(path.layerName??'')));
  const masks=activeExclusionRects(profile),crop=acquired.input.region.rect,notes=new Map<string,PipeSectionDiagnostic>();
  const add=(code:PipeSectionDiagnostic['code'],ids:string[]=[])=>{
    const sourcePathIds=[...new Set(ids)].sort(),key=JSON.stringify([code,sourcePathIds]);
    notes.set(key,{code,sourcePathIds});
  };
  const circles:Circle[]=[];
  for(const path of eligible){
    if(!isCurvePath(path))continue;
    if(symbolLayer(path.layerName)){add('competing-symbol-evidence',[path.id]);continue;}
    const bounds=pathGeometryBounds(path);
    const painted=pathPaintBounds({...path,strokeWidth:(path.strokeWidth+.0005)*2},bounds);
    if(!Number.isFinite(path.strokeWidth)||path.strokeWidth<=0||!painted||!insideBox(painted,crop)||
      sourceClipMayAffectPath(path)||masks.some(m=>boxesOverlap(m,painted))){
      add('clip-or-crop-uncertain',[path.id]);continue;
    }
    const indices=path.analytic?[0]:path.subpaths.map((_,i)=>i);
    const shapes=indices.map(i=>readOutline(path,i));
    const bad=shapes.filter(s=>'code' in s);
    if(bad.length){
      for(const s of bad)if('code' in s)add(s.code,[path.id]);
      continue; // a compound paint object may not mix contributing rings with unrelated ink
    }
    for(const shape of shapes)if('outline' in shape)circles.push({outline:shape.outline,strokeWidth:path.strokeWidth,layer:path.layerName});
  }

  const nativeText=acquired.text.filter(t=>t.text.trim()).map(t=>({x:t.x+t.width/2,y:t.y+t.height/2}));
  const ocrText=acquired.ocr.flatMap(c=>c.kind==='text'&&c.text.trim()?[transformPoint({x:c.width/2,y:c.height/2},c.matrix)]:[]);
  const centers=[...nativeText,...ocrText];
  const candidates:PipeSectionCandidate[]=[],acceptedPaths=new Set(circles.map(c=>c.outline.sourcePathId));
  const rejectedShapeBounds=acquired.paths.filter(path=>!acceptedPaths.has(path.id)&&
    (path.analytic||path.subpaths.some(s=>s.isClosed||s.operations.at(-1)?.type==='close')))
    .flatMap(path=>{const b=pathGeometryBounds(path);return b?[{b,id:path.id}]:[];});
  for(const O of circles){
    const outer=O.outline;
    const nested=circles.filter(I=>I!==O&&I.outline.radiusPt<outer.radiusPt&&
      dist(I.outline.center,outer.center)+I.outline.radiusPt<outer.radiusPt);
    if(!nested.length)continue;
    if(nested.length!==1){add('ambiguous-outlines',[outer.sourcePathId,...nested.map(c=>c.outline.sourcePathId)]);continue;}
    const I=nested[0],inner=I.outline,wallPt=outer.radiusPt-inner.radiusPt;
    const supportIds=[outer.sourcePathId,inner.sourcePathId];
    const centerTolerance=Math.min(.18,Math.max(.025,profile.tolerancePt*.45),wallPt*.07);
    if(I.layer!==O.layer||dist(outer.center,inner.center)>centerTolerance){
      add('non-concentric-outlines',supportIds);continue;
    }
    if(wallPt<Math.max(.3,O.strokeWidth+I.strokeWidth+outer.radialErrorBoundPt+inner.radialErrorBoundPt)){
      add('ambiguous-outlines',supportIds);continue;
    }
    // Any third ring overlapping the outside makes ownership ambiguous, not a
    // reason to choose the closest center or infer an intermediate diameter.
    const competing=circles.filter(x=>x!==I&&x!==O&&
      dist(x.outline.center,outer.center)<=x.outline.radiusPt+outer.radiusPt+centerTolerance);
    if(competing.length){add('ambiguous-outlines',[...supportIds,...competing.map(c=>c.outline.sourcePathId)]);continue;}
    const graphic=rejectedShapeBounds.filter(({b})=>{
      const nearest={x:Math.min(b.x+b.width,Math.max(b.x,outer.center.x)),y:Math.min(b.y+b.height,Math.max(b.y,outer.center.y))};
      return dist(nearest,outer.center)<=outer.radiusPt;
    });
    if(centers.some(p=>dist(p,outer.center)<=outer.radiusPt)||graphic.length){
      add('competing-symbol-evidence',[...supportIds,...graphic.map(x=>x.id)]);continue;
    }
    const center={x:(outer.center.x+inner.center.x)/2,y:(outer.center.y+inner.center.y)/2};
    const id=JSON.stringify([outlineKey(outer),outlineKey(inner)]);
    candidates.push({id,center,outer,inner,provenance:'native-vector-concentric-outlines'});
  }
  if(!candidates.length&&!notes.size){
    if(circles.length===1)add('single-outline',[circles[0].outline.sourcePathId]);
    else if(circles.length>1)add('non-concentric-outlines',circles.map(c=>c.outline.sourcePathId));
    else add('no-native-section-outlines');
  }else if(circles.length===1)add('single-outline',[circles[0].outline.sourcePathId]);
  return {status:candidates.length?'supported':'unresolved',candidates:candidates.sort((a,b)=>a.id.localeCompare(b.id)),
    diagnostics:[...notes.values()].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))};
}
