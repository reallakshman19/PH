import type {Axis,PartialPoint3} from './spatial';
export interface DeltaConstraint {id:string;from:string;to:string;deltaMm:PartialPoint3;weight?:number}
export interface PositionConstraint {id:string;nodeId:string;position:PartialPoint3;weight?:number}
export interface SolverInput {nodeIds:readonly string[];fixed?:Readonly<Record<string,PartialPoint3>>;deltas:readonly DeltaConstraint[];positions?:readonly PositionConstraint[]}
export interface Residual {constraintId:string;axis:Axis;errorMm:number}
export interface SolverResult {coordinates:Record<string,PartialPoint3>;residuals:Residual[];iterations:number}
/** Sparse weighted least squares for signed coordinate differences and position observations.
 * Fixed user coordinates are eliminated from the unknown vector, not approximated by weights.
 * Unanchored axes remain unspecified. Solve each axis independently using preconditioned CG.
 */
export function solveCoordinates(input:SolverInput,iterations=300,tolerance=1e-8):SolverResult{
  const coordinates:Record<string,PartialPoint3>=Object.fromEntries(input.nodeIds.map(id=>[id,{}])),residuals:Residual[]=[];
  let used=0;
  const weight=(w:number|undefined)=>w!==undefined&&Number.isFinite(w)&&w>0?w:1;
  for(const axis of ['x','y','z'] as const){
    const nodes=new Set(input.nodeIds),fixed=new Map<string,number>();
    for(const id of nodes){const n=input.fixed?.[id]?.[axis];if(n!==undefined&&Number.isFinite(n)){fixed.set(id,n);coordinates[id][axis]=n;}}
    const edges=input.deltas.flatMap(d=>{const v=d.deltaMm[axis];return nodes.has(d.from)&&nodes.has(d.to)&&v!==undefined&&Number.isFinite(v)?[{...d,v,w:weight(d.weight)}]:[];});
    const positions=(input.positions??[]).flatMap(p=>{const v=p.position[axis];return nodes.has(p.nodeId)&&v!==undefined&&Number.isFinite(v)?[{...p,v,w:weight(p.weight)}]:[];});
    const adjacency=new Map<string,string[]>();
    for(const e of edges){for(const [a,b] of [[e.from,e.to],[e.to,e.from]]){const list=adjacency.get(a)??[];list.push(b);adjacency.set(a,list);}}
    const active=new Set<string>([...fixed.keys(),...positions.map(p=>p.nodeId)]),queue=[...active];
    for(let i=0;i<queue.length;i++)for(const n of adjacency.get(queue[i])??[])if(!active.has(n)){active.add(n);queue.push(n);}
    const ids=[...active].filter(n=>!fixed.has(n)),index=new Map(ids.map((n,i)=>[n,i])),n=ids.length;
    const diag=new Float64Array(n),rhs=new Float64Array(n),links:{i:number;j:number;w:number}[]=[];
    for(const e of edges){
      if(!active.has(e.from)||!active.has(e.to)||e.from===e.to)continue;
      const i=index.get(e.from),j=index.get(e.to);
      if(i!==undefined){diag[i]+=e.w;rhs[i]-=e.w*e.v;if(j===undefined)rhs[i]+=e.w*(fixed.get(e.to)??0);}
      if(j!==undefined){diag[j]+=e.w;rhs[j]+=e.w*e.v;if(i===undefined)rhs[j]+=e.w*(fixed.get(e.from)??0);}
      if(i!==undefined&&j!==undefined)links.push({i,j,w:e.w});
    }
    for(const p of positions){const i=index.get(p.nodeId);if(i!==undefined){diag[i]+=p.w;rhs[i]+=p.w*p.v;}}
    const mul=(x:Float64Array)=>{
      const y=x.map((v,i)=>diag[i]*v);
      for(const l of links){y[l.i]-=l.w*x[l.j];y[l.j]-=l.w*x[l.i];}return y;
    };
    const dot=(a:Float64Array,b:Float64Array)=>a.reduce((s,v,i)=>s+v*b[i],0);
    const x=new Float64Array(n),r=rhs.slice(),z=r.map((v,i)=>diag[i]>0?v/diag[i]:0),p=z.slice();
    let rz=dot(r,z),k=0;
    const threshold=tolerance*Math.max(1,Math.sqrt(dot(rhs,rhs)));
    for(;k<iterations&&Math.sqrt(dot(r,r))>threshold;k++){
      const ap=mul(p),den=dot(p,ap);if(!(den>0)||!Number.isFinite(den))break;
      const a=rz/den;
      for(let i=0;i<n;i++){x[i]+=a*p[i];r[i]-=a*ap[i];z[i]=diag[i]>0?r[i]/diag[i]:0;}
      const next=dot(r,z),beta=rz===0?0:next/rz;rz=next;
      for(let i=0;i<n;i++)p[i]=z[i]+beta*p[i];
    }
    used=Math.max(used,k);
    ids.forEach((id,i)=>{if(Number.isFinite(x[i]))coordinates[id][axis]=x[i];});
    for(const e of edges){const a=coordinates[e.from][axis],b=coordinates[e.to][axis];if(a!==undefined&&b!==undefined)residuals.push({constraintId:e.id,axis,errorMm:b-a-e.v});}
    for(const p of positions){const a=coordinates[p.nodeId][axis];if(a!==undefined)residuals.push({constraintId:p.id,axis,errorMm:a-p.v});}
  }
  return {coordinates,residuals,iterations:used};
}
