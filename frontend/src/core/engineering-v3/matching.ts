/** Weighted matching per conflict component. Small components are optimized exactly;
 * large components use deterministic greedy matching with two-edge local improvements.
 * All unmatched primitives remain available as native geometry.
 */
export interface MatchEdge {left:string;right:string;weight:number}
export function selectMatching<T extends MatchEdge>(edges:readonly T[]):T[]{
  const ordered=[...edges].filter(e=>e.left!==e.right&&e.weight>0).sort((a,b)=>b.weight-a.weight||a.left.localeCompare(b.left)||a.right.localeCompare(b.right));
  const adjacency=new Map<string,T[]>();
  for(const e of ordered)for(const id of [e.left,e.right]){
    const list=adjacency.get(id)??[];list.push(e);adjacency.set(id,list);
  }
  const seen=new Set<string>(),result:T[]=[];
  for(const start of adjacency.keys()){
    if(seen.has(start))continue;
    const ids=[start];seen.add(start);
    for(let i=0;i<ids.length;i++)for(const e of adjacency.get(ids[i])??[]){
      const n=e.left===ids[i]?e.right:e.left;
      if(!seen.has(n)){seen.add(n);ids.push(n);}
    }
    if(ids.length<=18){
      const index=new Map(ids.map((id,i)=>[id,i])),memo=new Map<number,{weight:number;edges:T[]}>();
      const solve=(mask:number):{weight:number;edges:T[]}=>{
        if(!mask)return {weight:0,edges:[]};
        const cached=memo.get(mask);if(cached)return cached;
        const bit=mask&-mask,i=31-Math.clz32(bit),rest=mask^bit;
        let best=solve(rest);
        for(const e of adjacency.get(ids[i])??[]){
          const j=index.get(e.left===ids[i]?e.right:e.left);
          if(j===undefined||!(rest&(1<<j)))continue;
          const tail=solve(rest^(1<<j)),weight=tail.weight+e.weight;
          if(weight>best.weight+1e-10)best={weight,edges:[e,...tail.edges]};
        }
        memo.set(mask,best);return best;
      };
      result.push(...solve((1<<ids.length)-1).edges);
    }else{
      const group=new Set(ids),candidates=ordered.filter(e=>group.has(e.left));
      const selected=new Map<string,T>();
      const add=(e:T)=>{selected.set(e.left,e);selected.set(e.right,e);};
      const remove=(e:T)=>{selected.delete(e.left);selected.delete(e.right);};
      for(const e of candidates)if(!selected.has(e.left)&&!selected.has(e.right))add(e);
      for(let pass=0;pass<3;pass++){
        for(const e of candidates){
          const old=[...new Set([selected.get(e.left),selected.get(e.right)].filter((x):x is T=>x!==undefined))];
          if(old.includes(e))continue;
          if(e.weight>old.reduce((s,x)=>s+x.weight,0)+1e-10){old.forEach(remove);add(e);}
        }
        for(const e of candidates)if(!selected.has(e.left)&&!selected.has(e.right))add(e);
      }
      result.push(...new Set(selected.values()));
    }
  }
  return result;
}
