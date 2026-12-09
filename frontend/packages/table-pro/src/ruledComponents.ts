import type { SourceLine,SourceRect } from './reconstruction.js';
type Rule={id:number;horizontal:boolean;at:number;lo:number;hi:number};
export interface RuledComponent {region:SourceRect;lines:SourceLine[]}
/** Partition physical rule connectivity, not text alignment. Coalesce
 * collinear touching intervals, then join crossings using sorted axes.
 * A disconnected grid cannot contribute phantom rows to another grid. */
export function partitionRuledComponents(lines:readonly SourceLine[],tolerance:number):RuledComponent[]{
 const rules:Rule[]=[];
 for(const l of lines){
  if(![l.x1,l.y1,l.x2,l.y2].every(Number.isFinite))continue;
  const dx=Math.abs(l.x2-l.x1),dy=Math.abs(l.y2-l.y1);
  const horizontal=dx>=2*tolerance&&dy<=Math.min(tolerance,dx*.12);
  if(!horizontal&&!(dy>=2*tolerance&&dx<=Math.min(tolerance,dy*.12)))continue;
  const at=horizontal?(l.y1+l.y2)/2:(l.x1+l.x2)/2;
  const a=horizontal?l.x1:l.y1,b=horizontal?l.x2:l.y2;
  rules.push({id:rules.length,horizontal,at,lo:Math.min(a,b),hi:Math.max(a,b)});
 }
 const parent=Int32Array.from(rules,(_,i)=>i);
 const find=(i:number):number=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;};
 const join=(a:number,b:number)=>{a=find(a);b=find(b);if(a!==b)parent[b]=a;};
 const axis=(horizontal:boolean)=>{
  const sorted=rules.filter(r=>r.horizontal===horizontal).sort((a,b)=>a.at-b.at||a.lo-b.lo);
  const groups:Rule[][]=[];
  for(const r of sorted){const last=groups.at(-1);if(last&&r.at-last[0].at<=tolerance)last.push(r);else groups.push([r]);}
  // Merge intervals along each axis, keeping every original rule ID.
  return groups.flatMap(group=>{
   const at=group.reduce((n,r)=>n+r.at,0)/group.length;
   const merged:Rule[]=[];
   for(const r of group.slice().sort((a,b)=>a.lo-b.lo||a.hi-b.hi)){
    const last=merged.at(-1);
    if(last&&r.lo<=last.hi+tolerance){join(last.id,r.id);last.hi=Math.max(last.hi,r.hi);}
    else merged.push({...r,at});
   }
   return merged;
  });
 };
 const h=axis(true),v=axis(false);
 // A lone leader, underline or nearby colored mark can touch a real grid.
 // A supported rule spans at least two distinct orthogonal rule axes.
 const lower=(a:number)=>{let l=0,r=v.length;while(l<r){const m=(l+r)>>>1;if(v[m].at<a)l=m+1;else r=m;}return l;};
 const crossings=(visit:(r:Rule,c:Rule)=>void)=>{
  for(const r of h)for(let i=lower(r.lo-tolerance);i<v.length&&v[i].at<=r.hi+tolerance;i++){
   const c=v[i];if(r.at>=c.lo-tolerance&&r.at<=c.hi+tolerance)visit(r,c);
  }
 };
 const first=new Map<number,number>(),supported=new Set<number>();
 const note=(r:Rule,c:Rule)=>{if(first.has(r.id)){if(Math.abs(first.get(r.id)!-c.at)>tolerance)supported.add(r.id);}else first.set(r.id,c.at);};
 crossings((r,c)=>{note(r,c);note(c,r);});
 // Filter by the original collinear component before crossing joins mutate it.
 const retainedRoots=new Set([...h,...v].filter(r=>supported.has(r.id)).map(r=>find(r.id)));
 const retained=rules.filter(r=>retainedRoots.has(find(r.id)));
 crossings((r,c)=>{if(supported.has(r.id)&&supported.has(c.id))join(r.id,c.id);});
 const groups=new Map<number,Rule[]>();
 for(const r of retained){const k=find(r.id),g=groups.get(k)??[];g.push(r);groups.set(k,g);}
 const result:RuledComponent[]=[];
 for(const g of groups.values()){
  const h=g.filter(r=>r.horizontal),v=g.filter(r=>!r.horizontal);
  if(h.length<2||v.length<2)continue;
  let x=Infinity,y=Infinity,right=-Infinity,bottom=-Infinity;
  const ls=g.map(r=>{
   const l=r.horizontal?{x1:r.lo,y1:r.at,x2:r.hi,y2:r.at}:{x1:r.at,y1:r.lo,x2:r.at,y2:r.hi};
   x=Math.min(x,l.x1,l.x2);y=Math.min(y,l.y1,l.y2);right=Math.max(right,l.x1,l.x2);bottom=Math.max(bottom,l.y1,l.y2);return l;
  });
  if(right-x>tolerance&&bottom-y>tolerance)result.push({region:{x,y,width:right-x,height:bottom-y},lines:ls});
 }
 return result.sort((a,b)=>a.region.y-b.region.y||a.region.x-b.region.x);
}
