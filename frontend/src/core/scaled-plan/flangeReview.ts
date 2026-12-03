import type { Point2D } from '@/core/cad-geometry/types';
import type { SceneRect, SourceScenePath } from '@/core/cad-geometry/sourceScene';
import { arcPoint, MAX_TANGENT_ANGLE_DEG, MAX_TANGENT_GAP_PT, type ArcPair } from './elbowReview';
import { insidePlan, type PlanSpan } from './planCalibration';
import type { SelectedOutline } from './straightCenterline';

export type FlangeFrame = { origin:Point2D; axial:Point2D; normal:Point2D };
type Edge = { id:string; span:PlanSpan };
type Half = { pathId:string; face:Edge; shoulderIds:readonly string[]; extents:readonly [number,number] };
export type FlangeEnd = 'start'|'end';
export type FlangeWitness = {
  end:FlangeEnd; elbow:Half; straight:Half; matingGap:number;
  touchingOutlines:readonly string[];
};
export type FlangeAssessment = { witness:FlangeWitness|null; reason:string };
const CONTACT=1.5;
const ON_RIM=.9;
const SAME_STROKE=.75;
const diff=(a:Point2D,b:Point2D)=>({x:a.x-b.x,y:a.y-b.y});
const dot=(a:Point2D,b:Point2D)=>a.x*b.x+a.y*b.y;
const distance=(a:Point2D,b:Point2D)=>Math.hypot(a.x-b.x,a.y-b.y);
const mean=(a:Point2D,b:Point2D)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const project=(p:Point2D,f:FlangeFrame)=>({x:dot(diff(p,f.origin),f.axial),y:dot(diff(p,f.origin),f.normal)});
const range=(e:Edge,f:FlangeFrame)=>(e.span.map(p=>project(p,f)) as [Point2D,Point2D]).sort((a,b)=>a.y-b.y);
const numberRange=(a:number,b:number)=>[Math.min(a,b),Math.max(a,b)] as const;
const pageAngle=(s:PlanSpan,u:Point2D)=>Math.acos(Math.min(1,Math.abs(dot(diff(s[1],s[0]),u))/distance(...s)))*180/Math.PI;

function nativeLines(p:SourceScenePath,box:SceneRect):Edge[]|null {
  if(!p.paintingOp.includes('stroke')||p.dashArray?.length||p.subpaths.length>128)return null;
  const lines:Edge[]=[];
  for(const [i,s] of p.subpaths.entries()){
    let at:Point2D|undefined,first:Point2D|undefined;
    for(const [j,op] of s.operations.entries()){
      if(j>=128||op.type==='curve')return null; // projected faces are not edge-on evidence
      if(op.type==='move'){at=first=op.point;continue;}
      const next=op.type==='line'?op.point:first;
      if(!at||!next||!insidePlan(at,box)||!insidePlan(next,box))return null;
      if(distance(at,next)>.05)lines.push({id:`${p.id}/${i}/${j}`,span:[at,next]});
      if(lines.length>256)return null;
      at=next;
    }
  }
  return lines;
}

// Verify the rectangle has two end caps and an opposite rim, not just one
// transverse stroke. Faceted bands may split one rim across a few strokes.
function covered(intervals:(readonly[number,number])[],lo:number,hi:number):boolean{
  let cursor=lo;
  for (const [low,high] of intervals.sort((a,b)=>a[0]-b[0])){
    if(low>cursor+ON_RIM)break;
    cursor=Math.max(cursor,high);
  }
  return cursor>=hi-ON_RIM;
}

function halfCandidates(path:SourceScenePath,lines:Edge[],f:FlangeFrame,walls:readonly [Point2D,Point2D],direction:1|-1,bore:number):Half[]{
  const wall=walls.map(p=>project(p,f)).sort((a,b)=>a.y-b.y);
  const projected=lines.map(e=>({e,s:range(e,f)}));
  const candidates:Half[]=[];
  for(const {e,s:[low,high]} of projected){
    const t=(low.x+high.x)/2;
    const shoulder=Math.min(...wall.map(w=>direction*(t-w.x)));
    if(Math.abs(high.x-low.x)>ON_RIM||high.y-low.y<1.18*bore||high.y-low.y>2.2*bore
      ||wall[0].y-low.y<2||high.y-wall[1].y<2
      ||Math.abs((low.y+high.y-wall[0].y-wall[1].y)/2)>CONTACT
      ||shoulder<3||shoulder>.85*bore)continue;
    const capAt=(a:Point2D)=>projected.flatMap(({s:[v,w]})=>{
      if(Math.max(Math.abs(v.y-a.y),Math.abs(w.y-a.y))>ON_RIM)return [];
      if(Math.abs(v.x-a.x)>Math.abs(w.x-a.x))[v,w]=[w,v];
      const depth=(v.x-w.x)*direction;
      return distance(v,a)<=ON_RIM&&depth>=1.5&&depth<=.26*bore?[w.x]:[];
    });
    const highCaps=capAt(high);
    const capPairs=capAt(low).flatMap(a=>highCaps.filter(b=>Math.abs(b-a)<=ON_RIM).map(b=>(a+b)/2));
    for(const opposite of capPairs){
      const intervals=projected.filter(({s:[a,b]})=>Math.max(Math.abs(a.x-opposite),Math.abs(b.x-opposite))<=ON_RIM)
        .map(({s:[a,b]})=>[a.y,b.y] as const);
      if(!covered(intervals,low.y,high.y))continue;
      // Each adjacent outline must touch an actual shoulder stroke. That
      // shoulder must meet the back of the same rim (not a nearby leader).
      const shoulders=walls.map(p=>{
        const q=project(p,f);
        return projected.find(({s:[a,b]})=>{
          if(distance(q,a)>distance(q,b))[a,b]=[b,a];
          return distance(q,a)<=CONTACT&&Math.abs(b.x-opposite)<=ON_RIM&&
            b.y>=low.y-ON_RIM&&b.y<=high.y+ON_RIM&&
            direction*(b.x-a.x)>2&&Math.abs(b.y-a.y)>=1.5&&
            Math.sign(b.y-a.y)===Math.sign(q.y-(low.y+high.y)/2);
        });
      });
      if(shoulders[0]&&shoulders[1]&&shoulders[0].e.id!==shoulders[1].e.id){
        candidates.push({pathId:path.id,face:e,shoulderIds:[shoulders[0].e.id,shoulders[1].e.id],extents:[low.y,high.y]});
        break;
      }
    }
  }
  return candidates;
}

export function reviewFlangePocket(pair:ArcPair,edges:readonly SelectedOutline[],box:SceneRect,end:FlangeEnd) {
  const fail=(reason:string)=>({pocket:null,reason} as const);
  if(edges.length!==4)return fail('Select four adjoining pipe outlines first.');
  const sign=end==='start'?1:-1,theta=pair[end];
  const axial={x:sign*Math.sin(theta),y:-sign*Math.cos(theta)};
  const frame:FlangeFrame={origin:arcPoint(pair,theta),axial,normal:{x:-axial.y,y:axial.x}};
  const walls=pair.outlines.map(a=>arcPoint(a,a[end])) as [Point2D,Point2D];
  const p=walls.map(x=>project(x,frame)),bore=Math.abs(p[1].y-p[0].y);
  if(!Number.isFinite(bore)||bore<8)return fail('The two wall terminals are too close to verify a connector.');
  const matches=p.map(q=>edges.flatMap(e=>{
    if(!(pageAngle(e.span,axial)<=MAX_TANGENT_ANGLE_DEG)||!e.span.every(pt=>insidePlan(pt,box)))return [];
    const ends=e.span.map(pt=>({pt,...project(pt,frame)})).sort((a,b)=>a.x-b.x);
    const [a,b]=ends;
    return a.x-q.x>MAX_TANGENT_GAP_PT&&a.x-q.x<=bore&&b.x-a.x>=10&&Math.abs(a.y-q.y)<=CONTACT?[{edge:e,pt:a.pt}]:[];
  }));
  if(matches.some(x=>x.length!==1)||matches[0][0].edge===matches[1][0].edge)return fail('No unique aligned pair of straight wall terminals.');
  const terminals=matches.map(x=>x[0].pt) as [Point2D,Point2D];
  return {pocket:{frame,walls,terminals,wallSpan:bore,matchingEdges:matches.map(m=>m[0].edge)},reason:''};
}

export function assessFlangeEnd(paths:readonly SourceScenePath[],pair:ArcPair,edges:readonly SelectedOutline[],box:SceneRect,end:FlangeEnd):FlangeAssessment {
  const fail=(reason:string)=>({witness:null,reason});
  const {pocket,reason}=reviewFlangePocket(pair,edges,box,end);
  if(!pocket)return fail(reason);
  const {frame,walls,terminals,wallSpan:bore,matchingEdges}=pocket;
  const excluded=new Set([...pair.outlines.map(x=>x.id.split('/')[0]),...edges.flatMap(x=>x.pieceIds.map(id=>id.split('/')[0]))]);
  const elbow:Half[]=[],straight:Half[]=[];
  const mid=mean(mean(...walls),mean(...terminals));
  for(const path of paths){
    if(excluded.has(path.id))continue;
    const b=path.bounds;
    if(b.width>2.3*bore||b.height>2.3*bore||mid.x<b.x-bore||mid.x>b.x+b.width+bore||
      mid.y<b.y-bore||mid.y>b.y+b.height+bore)continue;
    const lines=nativeLines(path,box);
    if(!lines)continue;
    elbow.push(...halfCandidates(path,lines,frame,walls,1,bore));
    straight.push(...halfCandidates(path,lines,frame,terminals,-1,bore));
    if(elbow.length>64||straight.length>64)return fail('Too many candidate faces to review. Select a tighter plan region.');
  }
  const pairs=new Map<string,FlangeWitness>();
  for(const a of elbow)for(const b of straight){
    if(a.pathId===b.pathId)continue;
    const as=range(a.face,frame),bs=range(b.face,frame);
    const [lo,hi]=numberRange(bs[0].x-as[0].x,bs[1].x-as[1].x);
    if(lo<.5||hi>Math.min(5,bore*.17)||Math.abs(a.extents[0]-b.extents[0])>CONTACT||
      Math.abs(a.extents[1]-b.extents[1])>CONTACT)continue;
    // Duplicate faceting edges with identical endpoints are not separate evidence.
    const key=[a,b].map(h=>h.pathId+':'+h.face.span.map(q=>`${q.x.toFixed(2)},${q.y.toFixed(2)}`).sort().join(';')).join('|');
    pairs.set(key,{end,elbow:a,straight:b,matingGap:(lo+hi)/2,touchingOutlines:matchingEdges.flatMap(e=>[...e.pieceIds])});
  }
  const supported=[...pairs.values()].sort((a,b)=>a.matingGap-b.matingGap);
  const first=supported[0];
  if(!first)return fail('No supported edge-on flange pair touches both sets of wall terminals.');
  const sameRim=(a:Half,b:Half)=>{
    const ar=range(a.face,frame),br=range(b.face,frame);
    return a.pathId===b.pathId&&Math.max(distance(ar[0],br[0]),distance(ar[1],br[1]))<=SAME_STROKE;
  };
  // A filled and stroked PDF can supply both pen boundaries and internal
  // triangle edges for one outline. Group only like-ended strokes within
  // one source path; unrelated paths or distinct rims remain ambiguous.
  if(supported.some((a,i)=>supported.some((b,j)=>j>i&&(!sameRim(a.elbow,b.elbow)||!sameRim(a.straight,b.straight))))){
    return fail('More than one flange face pair fits this end.');
  }
  return {witness:first,reason:''};
}

export function confirmFlangeFace(witness:FlangeWitness,side:'elbow'|'straight',click:Point2D,radius:number):boolean {
  const distanceToFace=(h:Half)=>{
    const [a,b]=h.face.span,v=diff(b,a),t=Math.max(0,Math.min(1,dot(diff(click,a),v)/dot(v,v)));
    return distance(click,{x:a.x+t*v.x,y:a.y+t*v.y});
  };
  const own=distanceToFace(witness[side]),other=distanceToFace(witness[side==='elbow'?'straight':'elbow']);
  return own<=radius&&other-own>.5;
}
