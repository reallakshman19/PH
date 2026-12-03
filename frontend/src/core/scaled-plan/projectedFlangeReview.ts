import type { Point2D } from '@/core/cad-geometry/types';
import { sceneIntersects, type SceneRect, type SourceScenePath } from '@/core/cad-geometry/sourceScene';
import type { ArcPair } from './elbowReview';
import { reviewFlangePocket, type FlangeEnd, type FlangeFrame } from './flangeReview';
import { insidePlan } from './planCalibration';
import type { SelectedOutline } from './straightCenterline';

type Sample = { across:number; axial:number };
export type ProjectedRim = { id:string; pathId:string; layer?:string; trace:Point2D[]; profile:Sample[] };
export type RimPair = { first:ProjectedRim; second:ProjectedRim; minOffset:number; maxOffset:number };
export type ProjectedFlangeEvidence = { rims:ProjectedRim[]; pairs:RimPair[]; reason:string };
const STATIONS=9;
const FLATNESS=.25;
const LOCAL_PAD=6;
const MAX_RIMS=12;
const MAX_PATHS=128;

const project=(p:Point2D,f:FlangeFrame):Sample=>{
  const x=p.x-f.origin.x,y=p.y-f.origin.y;
  return {across:x*f.normal.x+y*f.normal.y,axial:x*f.axial.x+y*f.axial.y};
};

function bezier(a:Point2D,b:Point2D,c:Point2D,d:Point2D,t:number){
  const k=1-t;
  return {
    x:k*k*k*a.x+3*k*k*t*b.x+3*k*t*t*c.x+t*t*t*d.x,
    y:k*k*k*a.y+3*k*k*t*b.y+3*k*t*t*c.y+t*t*t*d.y,
  };
}

function at(profile:Sample[],across:number):number|null {
  const values:number[]=[];
  for(let i=1;i<profile.length;i++){
    const a=profile[i-1],b=profile[i];
    if(across<Math.min(a.across,b.across)||across>Math.max(a.across,b.across))continue;
    const w=b.across-a.across;
    if(Math.abs(w)<1e-7)return null;
    values.push(a.axial+(b.axial-a.axial)*(across-a.across)/w);
  }
  if(!values.length||Math.max(...values)-Math.min(...values)>FLATNESS)return null;
  return values[0];
}

function section(trace:Point2D[],f:FlangeFrame,span:number,from:number,to:number):Sample[]|null {
  const p=trace.map(q=>project(q,f));
  if(p[0].across>p[p.length-1].across)p.reverse();
  const low=Math.min(...p.map(q=>q.across)),high=Math.max(...p.map(q=>q.across)),width=high-low;
  if(width<1.18*span||width>2.2*span||Math.abs(high+low)>.16*span||
      low>-.54*span||high<.54*span||
      p.some(q=>q.axial<from-LOCAL_PAD||q.axial>to+LOCAL_PAD))return null;
  let far=low;
  for(const q of p){
    if(q.across<far-.9)return null; // reject loops and folded traces, not tiny returns at projected tips
    far=Math.max(far,q.across);
  }
  const profile:Sample[]=[];
  for(let i=0;i<STATIONS;i++){
    const across=low+width*(.10+.8*i/(STATIONS-1)),axial=at(p,across);
    if(axial===null)return null;
    profile.push({across,axial});
  }
  const ys=profile.map(q=>q.axial);
  const sag=ys[4]-(ys[0]+ys[8])/2;
  if(sag<Math.max(1.5,width*.08)||sag>.45*width||
     Math.min(ys[4]-ys[0],ys[4]-ys[8])<.6*sag||
     ys.some((y,i)=>i>0&&i<8&&y<(ys[i-1]+ys[i+1])/2-FLATNESS))return null;
  return p;
}

function compare(first:ProjectedRim,second:ProjectedRim):RimPair|null {
  if(first.pathId===second.pathId||first.layer!==second.layer)return null;
  const a=first.profile,b=second.profile;
  const bounds=(v:Sample[])=>[Math.min(...v.map(q=>q.across)),Math.max(...v.map(q=>q.across))] as const;
  const [al,ar]=bounds(a),[bl,br]=bounds(b);
  const low=Math.max(al,bl),high=Math.min(ar,br),width=high-low;
  if(width<=0||Math.max(Math.abs(al-bl),Math.abs(ar-br))>.08*width)return null;
  const shifts:number[]=[];
  for(let i=0;i<STATIONS;i++){
    const across=low+width*(.14+.72*i/(STATIONS-1)),av=at(a,across),bv=at(b,across);
    if(av===null||bv===null)return null;
    shifts.push(bv-av);
  }
  if(shifts[4]<0)return compare(second,first);
  const minOffset=Math.min(...shifts),maxOffset=Math.max(...shifts);
  return minOffset>=1.5&&maxOffset<=.32*width&&maxOffset-minOffset<=2
    ? {first,second,minOffset,maxOffset}:null;
}

export function assessProjectedFlange(paths:readonly SourceScenePath[],pair:ArcPair,edges:readonly SelectedOutline[],box:SceneRect,end:FlangeEnd):ProjectedFlangeEvidence {
  const fail=(reason:string):ProjectedFlangeEvidence=>({rims:[],pairs:[],reason});
  const basis=reviewFlangePocket(pair,edges,box,end);
  if(!basis.pocket)return fail(basis.reason);
  const {frame,walls,terminals,wallSpan}=basis.pocket;
  const from=Math.min(...walls.map(p=>project(p,frame).axial)),to=Math.max(...terminals.map(p=>project(p,frame).axial));
  const fitPoints=[...walls,...terminals];
  const xs=fitPoints.map(q=>q.x),ys=fitPoints.map(q=>q.y),pad=.75*wallSpan;
  const interest={x:Math.min(...xs)-pad,y:Math.min(...ys)-pad,width:Math.max(...xs)-Math.min(...xs)+2*pad,height:Math.max(...ys)-Math.min(...ys)+2*pad};
  const excluded=new Set([...pair.outlines.map(x=>x.id.split('/')[0]),...edges.flatMap(x=>x.pieceIds.map(id=>id.split('/')[0]))]);
  const rims:ProjectedRim[]=[];
  let examined=0;
  for(const path of paths){
    if(excluded.has(path.id)||!path.paintingOp.startsWith('stroke')||path.dashArray?.length||
      !sceneIntersects(path.bounds,interest)||Math.max(path.bounds.width,path.bounds.height)>3*wallSpan)continue;
    if(!path.subpaths.some(s=>s.operations.some(op=>op.type==='curve')))continue;
    if(++examined>MAX_PATHS)return fail('Too many curved sources in the fitting area to review.');
    for(const [i,sub] of path.subpaths.entries()){
      const [move,...ops]=sub.operations;
      if(move?.type!=='move'||ops.length<1||ops.length>8||ops.some(op=>op.type!=='curve'))continue;
      const trace=[move.point];
      for(const op of ops){
        if(op.type!=='curve')break;
        const start=trace[trace.length-1];
        for(let j=1;j<=24;j++)trace.push(bezier(start,op.p1,op.p2,op.p3,j/24));
      }
      if(!trace.every(p=>insidePlan(p,box)))continue;
      const profile=section(trace,frame,wallSpan,from,to);
      if(profile)rims.push({id:`${path.id}/${i}`,pathId:path.id,layer:path.layerName,trace,profile});
      if(rims.length>MAX_RIMS)return fail('Too many plausible projected outlines to distinguish.');
    }
  }
  const pairs=rims.flatMap((a,i)=>rims.slice(i+1).flatMap(b=>{const p=compare(a,b);return p?[p]:[];}));
  return {rims,pairs,reason:pairs.length>1?'Multiple drawn rim pairs fit the projection.'
    :pairs.length===1?'One pair of drawn rims fits the projection.'
      :'No distinct pair of drawn rims fits the projection.'};
}
