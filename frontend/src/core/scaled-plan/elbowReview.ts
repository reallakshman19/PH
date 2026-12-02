import type { Point2D } from '@/core/cad-geometry/types';
import type { SceneRect, SourceScenePath } from '@/core/cad-geometry/sourceScene';
import { insidePlan, type PlanSpan } from './planCalibration';
import type { SelectedOutline } from './straightCenterline';

const TURN=2*Math.PI, RAD=180/Math.PI;
export const MAX_TANGENT_GAP_PT=1.5;
export const MAX_TANGENT_ANGLE_DEG=5;
export interface ArcOutline {
  id:string;
  center:Point2D;
  radius:number;
  start:number;
  end:number;
  residual:number;
  layer?:string;
  source:'facets'|'curve';
}
export interface ArcPair {
  outlines:readonly [ArcOutline,ArcOutline];
  center:Point2D;
  radius:number;
  start:number;
  end:number;
  centerError:number;
}
export interface TangentReceipt {
  verified:boolean;
  maxGap:number;
  maxAngle:number;
  byEnd:readonly {gap:number;angle:number;forward:number;outline:SelectedOutline}[];
}

const sub=(a:Point2D,b:Point2D)=>({x:a.x-b.x,y:a.y-b.y});
const dot=(a:Point2D,b:Point2D)=>a.x*b.x+a.y*b.y;
const length=(p:Point2D)=>Math.hypot(p.x,p.y);
const dist=(a:Point2D,b:Point2D)=>length(sub(a,b));
const mod=(a:number)=>(a%TURN+TURN)%TURN;
const diff=(a:number,b:number)=>mod(a-b+Math.PI)-Math.PI;

export const arcPoint=(arc:Pick<ArcOutline,'center'|'radius'>,angle:number):Point2D=>({
  x:arc.center.x+arc.radius*Math.cos(angle), y:arc.center.y+arc.radius*Math.sin(angle),
});

export function fitElbowOutline(points:readonly Point2D[], id:string, source:ArcOutline['source'],layer?:string):ArcOutline {
  const unique=[...new Map(points.map(p=>[`${p.x.toFixed(4)},${p.y.toFixed(4)}`,p])).values()];
  if(unique.length<9||unique.length>2048||!unique.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)))throw new Error('Not enough curved outline evidence.');
  const mean=unique.reduce((a,p)=>({x:a.x+p.x/unique.length,y:a.y+p.y/unique.length}),{x:0,y:0});
  let xx=0,yy=0,xy=0,qx=0,qy=0;
  for(const p of unique){
    const {x,y}=sub(p,mean),q=(x*x+y*y)/2;
    xx+=x*x;yy+=y*y;xy+=x*y;qx+=x*q;qy+=y*q;
  }
  const det=xx*yy-xy*xy;
  if(det<=1e-8||det/(xx*yy)<.025)throw new Error('Outline is straight or poorly constrained.');
  const center={x:mean.x+(qx*yy-qy*xy)/det,y:mean.y+(qy*xx-qx*xy)/det};
  const radial=unique.map(p=>dist(p,center));
  const radius=radial.reduce((a,r)=>a+r,0)/radial.length;
  const residual=Math.max(...radial.map(r=>Math.abs(r-radius)));
  if(radius<8||residual>Math.min(1.25,radius*.04))throw new Error('Outline does not support a circular bend.');
  const angles=unique.map(p=>mod(Math.atan2(p.y-center.y,p.x-center.x))).sort((a,b)=>a-b);
  let widest=-1,start=0;
  for(let i=0;i<angles.length;i++){
    const next=angles[(i+1)%angles.length]+(i===angles.length-1?TURN:0);
    if(next-angles[i]>widest){widest=next-angles[i];start=mod(next);}
  }
  const sweep=TURN-widest;
  if(sweep*RAD<25||sweep*RAD>130)throw new Error('Outline is not a bounded elbow arc.');
  const sorted=angles.map(angle=>{const d=mod(angle-start);return d>TURN-1e-8?0:d;}).sort((a,b)=>a-b);
  if(new Set(sorted.map(a=>Math.floor(a/sweep*9))).size<6)throw new Error('Outline has insufficient angular coverage.');
  if(sorted.some((angle,i)=>i>0&&angle-sorted[i-1]>Math.PI/7))throw new Error('Outline contains an unsupported break in the curve.');
  return {id,center,radius,start,end:start+sweep,residual,layer,source};
}

function usedInBox(p:Point2D,b:SceneRect,margin=0){return insidePlan(p,{x:b.x-margin,y:b.y-margin,width:b.width+2*margin,height:b.height+2*margin});}
function segmentDistance(p:Point2D,a:Point2D,b:Point2D){
  const v=sub(b,a),n=dot(v,v);
  if(!n)return dist(p,a);
  const t=Math.max(0,Math.min(1,dot(sub(p,a),v)/n));
  return dist(p,{x:a.x+t*v.x,y:a.y+t*v.y});
}
function cubic(a:Point2D,b:Point2D,c:Point2D,d:Point2D,t:number){
  const v=1-t,w=[v*v*v,3*v*v*t,3*v*t*t,t*t*t],p=[a,b,c,d];
  return p.reduce((q,n,i)=>({x:q.x+n.x*w[i],y:q.y+n.y*w[i]}),{x:0,y:0});
}

export function pickElbowOutline(paths:readonly SourceScenePath[], click:Point2D,box:SceneRect,radiusPt:number):ArcOutline {
  if(!insidePlan(click,box))throw new Error('Choose a curved outline inside the calibrated plan.');
  const hits:{outline:ArcOutline;distance:number}[]=[];
  for(const path of paths){
    if(!path.paintingOp.includes('stroke')||path.dashArray?.length||!usedInBox(click,path.bounds,radiusPt))continue;
    const facets:Point2D[]=[],segments:PlanSpan[]=[],curves:{samples:Point2D[];segments:PlanSpan[];id:string}[]=[];
    path.subpaths.forEach((s,j)=>{
      let p:Point2D|undefined,first:Point2D|undefined,run:typeof curves[number]|null=null;
      s.operations.forEach((op,k)=>{
        if(op.type==='curve'&&p){
          if(!run){run={samples:[p],segments:[],id:`${path.id}/${j}/${k}`};curves.push(run);}
          const a=p;
          for(let i=1;i<=16;i++){const q=cubic(a,op.p1,op.p2,op.p3,i/16);run.segments.push([run.samples.at(-1)!,q]);run.samples.push(q);}
          p=op.p3;return;
        }
        run=null;
        if(op.type==='move'){p=first=op.point;facets.push(p);return;}
        const q=op.type==='line'?op.point:first;
        if(p&&q){facets.push(q);segments.push([p,q]);}
        p=q;
      });
    });
    const add=(pts:Point2D[],pieces:PlanSpan[],id:string,kind:ArcOutline['source'])=>{
      if(pts.length<9||pts.length>2048||!pts.every(p=>insidePlan(p,box)))return;
      const proximity=pieces.reduce((d,s)=>Math.min(d,segmentDistance(click,...s)),Infinity);
      if(proximity>radiusPt)return;
      try {
        const outline=fitElbowOutline(pts,id,kind,path.layerName);
        if(kind==='facets'&&pieces.some(s=>dist(...s)>outline.radius*.34))return;
        hits.push({outline,distance:proximity});
      } catch { /* visual matches that are not supported arcs aren't offered */ }
    };
    for(const c of curves)add(c.samples,c.segments,c.id,'curve');
    if(curves.length===0&&path.paintingOp.includes('fill'))add(facets,segments,path.id,'facets');
  }
  hits.sort((a,b)=>a.distance-b.distance||a.outline.id.localeCompare(b.outline.id));
  if(!hits.length)throw new Error('No supported circular outline found under the pointer.');
  if(hits.length>1&&hits[1].distance-hits[0].distance<=.75)throw new Error('More than one curved outline is under the pointer.');
  return hits[0].outline;
}

export function pairElbowOutlines(a:ArcOutline,b:ArcOutline,box:SceneRect):ArcPair{
  if(a.id===b.id||Math.abs(a.radius-b.radius)<2)throw new Error('Choose two distinct curved outlines.');
  if(a.layer&&b.layer&&a.layer!==b.layer)throw new Error('Curved outlines are on different layers.');
  const centerError=dist(a.center,b.center);
  if(centerError>1||Math.abs(diff(a.start,b.start))*RAD>4||Math.abs(diff(a.end,b.end))*RAD>4){
    throw new Error('Curved outlines do not support the same bend.');
  }
  const center={x:(a.center.x+b.center.x)/2,y:(a.center.y+b.center.y)/2};
  const radius=(a.radius+b.radius)/2,start=a.start+diff(b.start,a.start)/2,end=a.end+diff(b.end,a.end)/2;
  const pair={outlines:[a,b] as const,center,radius,start,end,centerError};
  const extremalAngles=[start,end];
  for(let q=Math.ceil(start/(Math.PI/2));q*Math.PI/2<end;q++)extremalAngles.push(q*Math.PI/2);
  if(!extremalAngles.every(angle=>insidePlan(arcPoint(pair,angle),box))) {
    throw new Error('The proposed bend leaves the calibrated region.');
  }
  return pair;
}

export function checkElbowTangents(pair:ArcPair, edges:readonly SelectedOutline[]):TangentReceipt {
  const ids=edges.flatMap(e=>[...e.pieceIds]);
  if(edges.length!==4||new Set(ids).size!==ids.length)throw new Error('Pick four distinct adjoining straight outlines.');
  const ends=pair.outlines.flatMap(arc=>[arc.start,arc.end].map((angle,index)=>({
    point:arcPoint(arc,angle), ray:{x:(index===0?1:-1)*Math.sin(angle),y:(index===0?-1:1)*Math.cos(angle)},
  })));
  const scores=ends.map(({point,ray})=>edges.map(outline=>{
    const v=sub(outline.span[1],outline.span[0]);
    const angle=Math.acos(Math.min(1,length(v)>0?Math.abs(dot(ray,v)/length(v)):0))*RAD;
    const forward=Math.max(...outline.span.map(p=>dot(sub(p,point),ray)));
    return {outline,gap:segmentDistance(point,...outline.span),angle,forward};
  }));
  const pairing=(remaining:number[]):number[][]=>remaining.length
    ? remaining.flatMap(i=>pairing(remaining.filter(j=>j!==i)).map(next=>[i,...next])):[[]];
  const choices=pairing([0,1,2,3]).map(indices=>indices.map((j,i)=>scores[i][j]));
  const pass=(row:typeof choices[number])=>row.every(t=>t.gap<=MAX_TANGENT_GAP_PT&&t.angle<=MAX_TANGENT_ANGLE_DEG&&t.forward>=10);
  const score=(row:typeof choices[number])=>row.reduce((v,t)=>v+t.gap+t.angle+Math.max(0,10-t.forward),0);
  const valid=choices.filter(pass);
  const byEnd=valid.length===1?valid[0]:choices.sort((a,b)=>score(a)-score(b))[0];
  return {verified:valid.length===1,byEnd,maxGap:Math.max(...byEnd.map(x=>x.gap)),maxAngle:Math.max(...byEnd.map(x=>x.angle))};
}
