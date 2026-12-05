import {mergeCollinearSegments} from '../cad-geometry/collinearMerge';
import type {CadLineSegment,Point2D} from '../cad-geometry/types';
import {segmentEnvelope} from '../engineering-canvas/curveIntersections';
import type {CurvePiece,RegionProfile} from './contracts';
import {activeExclusionRects,boxesOverlap,dist,dot,expandBox,mergeIntervals,pointAt,SpatialEnvelopeGrid,sub} from './geometry';

/** Consolidate only unambiguous, same-style straight continuations before OD pairing.
 * Keep original members so route identity and unpaired source geometry survive.
 */
export function consolidateBoundaries(pieces:readonly CurvePiece[],tol:number):CurvePiece[]{
  if(!Number.isFinite(tol)||tol<=0)return [...pieces];
  const lines=pieces.filter(p=>p.curve.kind==='line'),other=pieces.filter(p=>p.curve.kind!=='line');
  type End={index:number;point:Point2D};
  const bins=new Map<string,End[]>(),key=(x:number,y:number)=>x+','+y;
  const cell=(v:number)=>Math.floor(v/tol);
  lines.forEach((p,index)=>{
    if(p.curve.kind!=='line')return;
    for(const point of [p.curve.line.a,p.curve.line.b]){
      const k=key(cell(point.x),cell(point.y)),bucket=bins.get(k)??[];
      bucket.push({index,point});bins.set(k,bucket);
    }
  });
  const near=(point:Point2D,index:number):End[]=>{
    const result:End[]=[];
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)
      for(const e of bins.get(key(cell(point.x)+dx,cell(point.y)+dy))??[])
        if(e.index!==index&&dist(e.point,point)<=tol)result.push(e);
    return result;
  };
  const asLine=(p:CurvePiece):CadLineSegment=>{
    if(p.curve.kind!=='line')throw Error('Expected line');
    const {a,b}=p.curve.line;
    return {id:p.id,start:a,end:b,length:dist(a,b),strokeWidth:p.strokeWidth};
  };
  const adjacency=lines.map(()=>new Set<number>());
  lines.forEach((p,i)=>{
    if(p.curve.kind!=='line')return;
    for(const point of [p.curve.line.a,p.curve.line.b]){
      const candidates=near(point,i);
      if(candidates.length!==1)continue;
      const e=candidates[0],q=lines[e.index];
      if(p.style!==q.style||near(e.point,e.index).length!==1)continue;
      if(mergeCollinearSegments([asLine(p),asLine(q)],{distanceTolerance:tol}).lines.length!==1)continue;
      adjacency[i].add(e.index);adjacency[e.index].add(i);
    }
  });
  const seen=new Set<number>(),result:CurvePiece[]=[...other];
  for(let i=0;i<lines.length;i++){
    if(seen.has(i))continue;
    const group:number[]=[],queue=[i];seen.add(i);
    for(let k=0;k<queue.length;k++){
      const j=queue[k];group.push(j);
      for(const next of adjacency[j])if(!seen.has(next)){seen.add(next);queue.push(next);}
    }
    const members=group.map(j=>lines[j]);
    if(members.length===1){result.push(members[0]);continue;}
    // Connected chain endpoints are projected onto the seed direction.
    const seed=asLine(members[0]),dx=seed.end.x-seed.start.x,dy=seed.end.y-seed.start.y,len=seed.length;
    if(len<=1e-9){result.push(...members);continue;}
    const ux=dx/len,uy=dy/len;
    let low=Infinity,high=-Infinity,maxDeviation=0;
    for(const m of members)for(const q of [asLine(m).start,asLine(m).end]){
      const x=q.x-seed.start.x,y=q.y-seed.start.y,t=x*ux+y*uy;
      low=Math.min(low,t);high=Math.max(high,t);maxDeviation=Math.max(maxDeviation,Math.abs(x*uy-y*ux));
    }
    if(maxDeviation>tol){result.push(...members);continue;}
    const ids=members.flatMap(m=>m.memberIds??[m.id]).sort();
    const memberIntervals=mergeIntervals(members.flatMap(m=>m.memberIntervals??(m.interval?[m.interval]:[])));
    const at=(t:number)=>({x:seed.start.x+t*ux,y:seed.start.y+t*uy});
    result.push({...members[0],id:JSON.stringify(ids),memberIds:ids,...(memberIntervals.length?{memberIntervals}:{}),curve:{kind:'line',line:{a:at(low),b:at(high)}}});
  }
  return result;
}

const sameLineStyle=(a:CurvePiece,b:CurvePiece)=>
  a.paint===b.paint&&a.layer===b.layer&&a.dashed===b.dashed&&a.closed===b.closed&&a.clipped===b.clipped&&
  Math.abs(a.strokeWidth-b.strokeWidth)<=Math.max(.15,.15*Math.max(a.strokeWidth,b.strokeWidth));

function pointToSegmentDist(p:Point2D,a:Point2D,b:Point2D):number{
  const ab=sub(b,a),len2=dot(ab,ab);
  if(len2<=1e-12)return dist(p,a);
  const t=Math.max(0,Math.min(1,dot(sub(p,a),ab)/len2));
  return dist(p,{x:a.x+ab.x*t,y:a.y+ab.y*t});
}

/** Consolidates fragmented collinear straight pieces across different PDF paths separated by small
 * plotter export gaps, while refusing to bridge across exclusion masks, branches, or fittings. */
export function consolidateFragmentedLines(pieces:readonly CurvePiece[],profile:RegionProfile):CurvePiece[]{
  const tol=profile.tolerancePt;
  if(!Number.isFinite(tol)||tol<=0||pieces.length<2)return [...pieces];
  const eligible:CurvePiece[]=[],other:CurvePiece[]=[];
  for(const p of pieces){
    if(p.curve.kind==='line'&&!p.closed&&!p.clipped&&!p.dashed&&p.paint.includes('stroke'))eligible.push(p);
    else other.push(p);
  }
  if(eligible.length<2)return [...pieces];

  const maxGap=Math.min(3.5,Math.max(tol*3,1.5));
  const obstacles=pieces.map(p=>({piece:p,box:segmentEnvelope(p.curve)}));
  const obstacleGrid=new SpatialEnvelopeGrid<number>(Math.max(8,maxGap*2));
  obstacles.forEach((o,i)=>obstacleGrid.insert(i,o.box));
  const exclusions=activeExclusionRects(profile);

  type FragEnd={index:number;end:0|1;pt:Point2D;other:Point2D};
  const endGrid=new SpatialEnvelopeGrid<FragEnd>(Math.max(6,maxGap*2));
  const endsOf=(index:number):[FragEnd,FragEnd]=>{
    const c=eligible[index].curve;
    if(c.kind!=='line')throw Error('Expected line');
    return [{index,end:0,pt:c.line.a,other:c.line.b},{index,end:1,pt:c.line.b,other:c.line.a}];
  };
  eligible.forEach((_,index)=>{
    const [e0,e1]=endsOf(index);
    endGrid.insert(e0,{x:e0.pt.x,y:e0.pt.y,width:0,height:0});
    endGrid.insert(e1,{x:e1.pt.x,y:e1.pt.y,width:0,height:0});
  });

  const obstructedGap=(ptA:Point2D,ptB:Point2D,idxA:number,idxB:number,pad:number)=>{
    const gBox=expandBox({x:Math.min(ptA.x,ptB.x),y:Math.min(ptA.y,ptB.y),width:Math.abs(ptB.x-ptA.x),height:Math.abs(ptB.y-ptA.y)},pad);
    for(const rect of exclusions)if(boxesOverlap(gBox,rect))return true;
    const idA=eligible[idxA].id,idB=eligible[idxB].id,mid={x:(ptA.x+ptB.x)/2,y:(ptA.y+ptB.y)/2};
    for(const obsIdx of obstacleGrid.query(gBox)){
      const o=obstacles[obsIdx];
      if(o.piece.id===idA||o.piece.id===idB||!boxesOverlap(gBox,o.box))continue;
      const seg=o.piece.curve;
      if(seg.kind==='line'){
        if(pointToSegmentDist(mid,seg.line.a,seg.line.b)<=pad)return true;
      }else{
        for(const t of [0,.25,.5,.75,1])if(dist(mid,pointAt(seg,t))<=pad)return true;
      }
    }
    return false;
  };

  const cosTol=Math.cos(2*Math.PI/180),latTol=Math.max(tol,.35);
  const partner=new Map<string,{targetKey:string;otherIndex:number;dist:number}>();
  const endKey=(index:number,end:0|1)=>index+':'+end;

  for(let i=0;i<eligible.length;i++){
    const p=eligible[i];
    for(const e of endsOf(i)){
      const dVec=sub(e.pt,e.other),len=dist(e.other,e.pt);
      if(len<1e-8)continue;
      const uOut={x:dVec.x/len,y:dVec.y/len};
      const localGap=Math.min(3.5,Math.max(tol*3,p.strokeWidth*1.5));
      const candidates:FragEnd[]=[];
      for(const cand of endGrid.query(expandBox({x:e.pt.x,y:e.pt.y,width:0,height:0},localGap))){
        if(cand.index===i)continue;
        const g=dist(e.pt,cand.pt);
        if(g>localGap)continue;
        candidates.push(cand);
      }
      // Require an unambiguous collinear mate (never link across T/cross intersections).
      const valid:Array<{cand:FragEnd;g:number}>=[];
      let blocker=false;
      for(const cand of candidates){
        const q=eligible[cand.index];
        const cVec=sub(cand.other,cand.pt),cLen=dist(cand.pt,cand.other);
        if(cLen<1e-8)continue;
        const uIn={x:cVec.x/cLen,y:cVec.y/cLen};
        const g=dist(e.pt,cand.pt);
        if(!sameLineStyle(p,q)||dot(uOut,uIn)<cosTol){
          if(g<=Math.max(tol*1.5,p.strokeWidth))blocker=true;
          continue;
        }
        const lat=Math.abs((cand.pt.x-e.pt.x)*(-uOut.y)+(cand.pt.y-e.pt.y)*uOut.x);
        if(lat>latTol){
          if(g<=Math.max(tol*1.5,p.strokeWidth))blocker=true;
          continue;
        }
        if(g>1e-6){
          const gDir={x:(cand.pt.x-e.pt.x)/g,y:(cand.pt.y-e.pt.y)/g};
          if(dot(uOut,gDir)<cosTol)continue;
        }
        valid.push({cand,g});
      }
      if(!blocker&&valid.length===1){
        const {cand,g}=valid[0];
        if(g<=tol||!obstructedGap(e.pt,cand.pt,i,cand.index,Math.max(tol*1.5,p.strokeWidth*.75))){
          partner.set(endKey(i,e.end),{targetKey:endKey(cand.index,cand.end),otherIndex:cand.index,dist:g});
        }
      }
    }
  }

  const adj=eligible.map(()=>new Set<number>());
  for(const [k,v] of partner){
    if(partner.get(v.targetKey)?.targetKey===k){
      const src=Number(k.split(':')[0]);
      adj[src].add(v.otherIndex);adj[v.otherIndex].add(src);
    }
  }

  const seen=new Set<number>(),out:CurvePiece[]=[...other];
  for(let i=0;i<eligible.length;i++){
    if(seen.has(i))continue;
    const queue=[i];seen.add(i);
    for(let k=0;k<queue.length;k++)for(const next of adj[queue[k]])if(!seen.has(next)){seen.add(next);queue.push(next);}
    if(queue.length===1){out.push(eligible[i]);continue;}
    const members=queue.map(idx=>eligible[idx]);
    const seed=members[0].curve;if(seed.kind!=='line')continue;
    const dx=seed.line.b.x-seed.line.a.x,dy=seed.line.b.y-seed.line.a.y,len=Math.hypot(dx,dy);
    if(len<=1e-9){out.push(...members);continue;}
    const ux=dx/len,uy=dy/len;
    let lo=Infinity,hi=-Infinity,maxDev=0;
    const oriented:Array<{piece:CurvePiece;pos:number}>=[];
    for(const m of members){
      if(m.curve.kind!=='line')continue;
      const pts=[m.curve.line.a,m.curve.line.b];
      let mLo=Infinity;
      for(const pt of pts){
        const rx=pt.x-seed.line.a.x,ry=pt.y-seed.line.a.y,t=rx*ux+ry*uy;
        lo=Math.min(lo,t);hi=Math.max(hi,t);mLo=Math.min(mLo,t);
        maxDev=Math.max(maxDev,Math.abs(rx*uy-ry*ux));
      }
      oriented.push({piece:m,pos:mLo});
    }
    if(maxDev>latTol){out.push(...members);continue;}
    oriented.sort((a,b)=>a.pos-b.pos);
    const ordered=oriented.map(o=>o.piece);
    const ids=[...new Set(ordered.flatMap(m=>m.memberIds??[m.id]))].sort();
    const memberIntervals=mergeIntervals(ordered.flatMap(m=>m.memberIntervals??(m.interval?[m.interval]:[])));
    const at=(t:number)=>({x:seed.line.a.x+t*ux,y:seed.line.a.y+t*uy});
    out.push({
      ...ordered[0],
      id:JSON.stringify(ids),
      memberIds:ids,
      ...(memberIntervals.length?{memberIntervals}:{}),
      curve:{kind:'line',line:{a:at(lo),b:at(hi)}},
    });
  }
  return out;
}
