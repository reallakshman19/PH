import type {CadHarvestedPath,Point2D} from '../cad-geometry/types';
import {pathSegments} from '../engineering-canvas/curveIntersections';
import {thinBinaryImage} from '../raster-vectorize/zhangSuenThinning';
import {traceSkeletonToPolylines} from '../raster-vectorize/polylineTracer';
import {binarizeGrayscale} from '../raster-vectorize/imageThreshold';
import type {PixelPolyline} from '../raster-vectorize/types';
import {segmentEnvelope} from '../engineering-canvas/curveIntersections';
import type {Box,Route,RegionProfile,CurvePiece} from './contracts';
import {boxesOverlap,curveLength,dist,expandBox,mergeIntervals,pointAt,clipCurve,SpatialEnvelopeGrid} from './geometry';

/** Two-pass chamfer distance to background. Width is a graphical estimate, never physical OD. */
export function distanceToBackground(mask:Uint8Array,w:number,h:number):Float32Array{
  const d=new Float32Array(mask.length),diag=Math.SQRT2;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x;d[i]=mask[i]?(x===0||y===0||x===w-1||y===h-1?1:Infinity):0;
  }
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x;if(!mask[i])continue;
    if(x)d[i]=Math.min(d[i],d[i-1]+1);
    if(y){d[i]=Math.min(d[i],d[i-w]+1);if(x)d[i]=Math.min(d[i],d[i-w-1]+diag);if(x+1<w)d[i]=Math.min(d[i],d[i-w+1]+diag);}
  }
  for(let y=h-1;y>=0;y--)for(let x=w-1;x>=0;x--){
    const i=y*w+x;if(!mask[i])continue;
    if(x+1<w)d[i]=Math.min(d[i],d[i+1]+1);
    if(y+1<h){d[i]=Math.min(d[i],d[i+w]+1);if(x)d[i]=Math.min(d[i],d[i+w-1]+diag);if(x+1<w)d[i]=Math.min(d[i],d[i+w+1]+diag);}
  }
  return d;
}
export function traceWidths(traces:readonly PixelPolyline[],distance:Float32Array,w:number,h:number,pxToPt:number):number[]{
  return traces.map(trace=>{
    const values:number[]=[];
    for(let i=2;i<trace.points.length;i+=2){
      const ax=trace.points[i-2],ay=trace.points[i-1],bx=trace.points[i],by=trace.points[i+1];
      const steps=Math.max(1,Math.ceil(Math.hypot(bx-ax,by-ay)/2));
      for(let j=0;j<=steps;j++){
        const x=Math.round(ax+(bx-ax)*j/steps),y=Math.round(ay+(by-ay)*j/steps);
        if(x>=0&&y>=0&&x<w&&y<h){const v=distance[y*w+x];if(v>0&&Number.isFinite(v))values.push(Math.max(1,2*v-1)*pxToPt);}
      }
    }
    values.sort((a,b)=>a-b);return values.length?values[Math.floor(values.length/2)]:0;
  });
}
export function rasterStrokeWidths(image:ImageData,traces:readonly PixelPolyline[],box:Box):number[]{
  const gray=new Uint8ClampedArray(image.width*image.height);
  for(let i=0;i<gray.length;i++)gray[i]=Math.round(.299*image.data[i*4]+.587*image.data[i*4+1]+.114*image.data[i*4+2]);
  const mask=binarizeGrayscale(gray,image.width,image.height,'bradley');
  return traceWidths(traces,distanceToBackground(mask,image.width,image.height),image.width,image.height,
    Math.sqrt(box.width*box.height/(image.width*image.height)));
}
type Edge={a:Point2D;b:Point2D};
/** Preserve PDF subpath winding; sample curves only for the derived mask, never replace native paths. */
function edgesOf(path:CadHarvestedPath):Edge[]{
  const result:Edge[]=[];
  if(path.analytic){
    const segments=pathSegments(path);
    for(const s of segments){
      const n=Math.max(16,Math.ceil(Math.abs(path.analytic.sweep)*Math.max(path.analytic.rx,path.analytic.ry)*2));
      let a=pointAt(s,0);
      for(let i=1;i<=n;i++){const b=pointAt(s,i/n);result.push({a,b});a=b;}
      const b=pointAt(s,0);if(dist(a,b)>1e-8)result.push({a,b});
    }
    return result;
  }
  for(const sub of path.subpaths){
    const segments=pathSegments({subpaths:[sub]});if(!segments.length)continue;
    const first=pointAt(segments[0],0);let last=first;
    for(const s of segments){
      const n=s.kind==='line'?1:Math.max(12,Math.ceil(dist(pointAt(s,0),pointAt(s,1))*2));
      let a=pointAt(s,0);
      for(let i=1;i<=n;i++){const b=pointAt(s,i/n);result.push({a,b});a=b;}
      last=a;
    }
    if(dist(last,first)>1e-8)result.push({a:last,b:first});
  }
  return result;
}
export function fillMask(path:CadHarvestedPath,box:Box,pxPerPt:number){
  const w=Math.max(3,Math.ceil(box.width*pxPerPt)+4),h=Math.max(3,Math.ceil(box.height*pxPerPt)+4);
  const mask=new Uint8Array(w*h),edges=edgesOf(path),evenOdd=path.paintingOp.includes('even-odd');
  for(let y=2;y<h-2;y++){
    const sy=box.y+(y-1.5)/pxPerPt,events:{x:number;delta:number}[]=[];
    for(const {a,b} of edges){
      if((a.y<=sy&&b.y>sy)||(b.y<=sy&&a.y>sy)){
        events.push({x:a.x+(sy-a.y)*(b.x-a.x)/(b.y-a.y),delta:b.y>a.y?1:-1});
      }
    }
    events.sort((a,b)=>a.x-b.x);
    let winding=0;
    for(let i=0;i+1<events.length;i++){
      winding+=events[i].delta;
      if(evenOdd?Math.abs(winding)%2===0:winding===0)continue;
      const lo=Math.max(2,Math.ceil((events[i].x-box.x)*pxPerPt+1.5));
      const hi=Math.min(w-2,Math.ceil((events[i+1].x-box.x)*pxPerPt+1.5));
      if(hi>lo)mask.fill(1,y*w+lo,y*w+hi);
    }
  }
  return {mask,w,h};
}
/** General filled outline fallback. Resolution adapts to local extent to bound memory, not admission. */
export function medialRoutes(paths:readonly CadHarvestedPath[],pieces:readonly CurvePiece[],profile:RegionProfile,region:Box,paired:readonly Route[]):Route[]{
  const covered=new Set(paired.flatMap(r=>r.sourceIds)),byPath=new Map<string,CurvePiece[]>();
  for(const p of pieces){const group=byPath.get(p.pathId)??[];group.push(p);byPath.set(p.pathId,group);}
  const pairedGrid=new SpatialEnvelopeGrid<Route>(Math.max(16,profile.maxPairWidthPt));
  const pairedBoxes=paired.map(r=>({r,box:expandBox(segmentEnvelope(r.curve),Math.max(profile.tolerancePt,(r.graphicalWidthPt??0)*.6))}));
  pairedBoxes.forEach(({r,box})=>pairedGrid.insert(r,box));
  const overlapsPaired=(a:Point2D,b:Point2D)=>{
    const qBox=expandBox({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y)},profile.tolerancePt);
    const mid={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
    for(const candidate of pairedGrid.query(qBox)){
      const pad=Math.max(profile.tolerancePt*2,(candidate.graphicalWidthPt??0)*.55);
      let nearMid=false,nearA=false,nearB=false;
      for(let i=0;i<=8;i++){
        const pt=pointAt(candidate.curve,i/8);
        if(dist(mid,pt)<=pad)nearMid=true;
        if(dist(a,pt)<=pad)nearA=true;
        if(dist(b,pt)<=pad)nearB=true;
      }
      if(nearMid&&nearA&&nearB)return true;
    }
    return false;
  };
  const routes:Route[]=[];
  for(const path of paths){
    if(!path.paintingOp.includes('fill')||path.clips?.length)continue;
    const group=byPath.get(path.id)??[];
    if(!group.length||group.every(p=>covered.has(p.id)))continue;
    const totalPerimeter=group.reduce((s,p)=>s+curveLength(p.curve),0);
    const coveredPerimeter=group.filter(p=>covered.has(p.id)).reduce((s,p)=>s+curveLength(p.curve),0);
    // A simple or predominantly paired outline is better represented by its analytic pair.
    if(group.length<=4&&group.some(p=>covered.has(p.id)))continue;
    if(totalPerimeter>0&&coveredPerimeter>=totalPerimeter*.5)continue;
    const edges=edgesOf(path);if(!edges.length)continue;
    let x=Infinity,y=Infinity,right=-Infinity,bottom=-Infinity;
    for(const e of edges)for(const p of [e.a,e.b]){x=Math.min(x,p.x);y=Math.min(y,p.y);right=Math.max(right,p.x);bottom=Math.max(bottom,p.y);}
    x=Math.max(x,region.x);y=Math.max(y,region.y);right=Math.min(right,region.x+region.width);bottom=Math.min(bottom,region.y+region.height);
    const box={x,y,width:right-x,height:bottom-y};if(box.width<=0||box.height<=0)continue;
    const area=box.width*box.height;
    const maxPx=area<=250_000?6:4;
    const px=Math.min(maxPx,Math.sqrt(1_000_000/area),2048/Math.max(box.width,box.height));
    const {mask,w,h}=fillMask(path,box,px),distance=distanceToBackground(mask,w,h);
    const traces=traceSkeletonToPolylines(thinBinaryImage(mask,w,h),w,h,{rdpEpsilonPx:.7,minLengthPx:2});
    const widths=traceWidths(traces,distance,w,h,1/px);
    const sourceIntervals=mergeIntervals(group.flatMap(p=>p.memberIntervals??(p.interval?[p.interval]:[])));
    traces.forEach((trace,i)=>{
      const width=widths[i];
      for(let j=2;j<trace.points.length;j+=2){
        const a={x:box.x+(trace.points[j-2]-1.5)/px,y:box.y+(trace.points[j-1]-1.5)/px};
        const b={x:box.x+(trace.points[j]-1.5)/px,y:box.y+(trace.points[j+1]-1.5)/px};
        if(dist(a,b)<profile.tolerancePt)continue;
        if(!boxesOverlap(region,{x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y)}))continue;
        if(overlapsPaired(a,b))continue;
        for(const [k,curve] of clipCurve({kind:'line',line:{a,b}},region).entries()){
          routes.push({id:JSON.stringify(['medial',path.id,i,j,k]),kind:'filled-outline',curve,graphicalWidthPt:width||undefined,sourceIds:group.map(p=>p.id),...(sourceIntervals.length?{sourceIntervals}:{}),layer:path.layerName});
        }
      }
    });
  }
  return routes;
}
