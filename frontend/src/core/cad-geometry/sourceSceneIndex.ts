import type { SceneRect,SourceScenePath } from './sourceScene';
/** Packed balanced BVH. Leaves refer to original path indices, not copies. */
export interface SourceSceneIndex { nodes:Float64Array; order:Uint32Array }
const stride=8,leafSize=16;
export function buildSourceSceneIndex(paths:readonly SourceScenePath[]):SourceSceneIndex{
 const order=Array.from({length:paths.length},(_,i)=>i),nodes:number[]=[];
 const build=(lo:number,hi:number):number=>{
  let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
  for(let i=lo;i<hi;i++){const b=paths[order[i]].bounds;x0=Math.min(x0,b.x);y0=Math.min(y0,b.y);x1=Math.max(x1,b.x+b.width);y1=Math.max(y1,b.y+b.height);}
  const node=nodes.length/stride;nodes.push(x0,y0,x1,y1,-1,-1,lo,hi);
  if(hi-lo>leafSize){
    const x=x1-x0>=y1-y0;
    const sorted=order.slice(lo,hi).sort((a,b)=>{const p=paths[a].bounds,q=paths[b].bounds;return (x?p.x+p.width/2-q.x-q.width/2:p.y+p.height/2-q.y-q.height/2)||a-b;});
    for(let i=0;i<sorted.length;i++)order[lo+i]=sorted[i];
    const mid=(lo+hi)>>>1,left=build(lo,mid),right=build(mid,hi);
    nodes[node*stride+4]=left;nodes[node*stride+5]=right;
  }return node;
 };
 if(paths.length)build(0,paths.length);
 return {nodes:Float64Array.from(nodes),order:Uint32Array.from(order)};
}
export function querySourceSceneIndex(index:SourceSceneIndex,paths:readonly SourceScenePath[],region:SceneRect):number[]{
 if(!index.nodes.length)return [];
 const result:number[]=[],stack=[0],{nodes,order}=index,x1=region.x+region.width,y1=region.y+region.height;
 while(stack.length){
  const n=stack.pop()!*stride;
  if(nodes[n]>x1||nodes[n+2]<region.x||nodes[n+1]>y1||nodes[n+3]<region.y)continue;
  if(nodes[n+4]>=0){stack.push(nodes[n+4],nodes[n+5]);continue;}
  for(let i=nodes[n+6];i<nodes[n+7];i++){const p=order[i],b=paths[p].bounds;
    if(b.x<=x1&&b.x+b.width>=region.x&&b.y<=y1&&b.y+b.height>=region.y)result.push(p);}
 }
 return result.sort((a,b)=>a-b);
}
