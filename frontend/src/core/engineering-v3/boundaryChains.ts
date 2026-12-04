import {mergeCollinearSegments} from '../cad-geometry/collinearMerge';
import type {CadLineSegment,Point2D} from '../cad-geometry/types';
import type {CurvePiece} from './contracts';
import {dist,mergeIntervals} from './geometry';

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
