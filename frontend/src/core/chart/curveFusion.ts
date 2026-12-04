import { controlPoints, evaluate, type VectorCurve } from './vectorChart';
import type { Point } from './manualChart';
import type { Label } from './autoCalibration';
import type { Pixels, Plot, RGB } from './rasterChart';
import { pickRgb } from './rasterChart';

function color(s:string):RGB|null{const m=/^#([0-9a-f]{6})$/i.exec(s);if(!m)return null;return [0,2,4].map(i=>parseInt(m[1].slice(i,i+2),16)) as RGB;}
const colorDistance=(a:RGB,b:RGB)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
function points(c:VectorCurve,limit=3000):Point[]{
 const stride=Math.max(1,Math.ceil(c.segments.length/limit));
 return c.segments.flatMap((s,i)=>{if(i%stride)return [];const cp=controlPoints(s);const length=cp.slice(1).reduce((sum,p,j)=>sum+Math.hypot(p.x-cp[j].x,p.y-cp[j].y),0);const count=Math.min(512,Math.max(2,Math.ceil(length/.004)));return Array.from({length:count+1},(_,j)=>evaluate(s,j/count));}).filter(p=>p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1);
}
/** Identify raster replicas of native geometry using color and raster-to-vector
 * spatial coverage. Retain both representations; only mark likely duplicates. */
export function fuseCandidates(vectors:VectorCurve[],rasters:VectorCurve[]):VectorCurve[]{
 const cell=.008;
 const index=(p:Point)=>[Math.floor(p.x/cell),Math.floor(p.y/cell)];
 const grids=vectors.map(v=>{const rgb=color(v.color),samples=points(v);const grid=new Map<string,Point[]>();for(const p of samples){const k=index(p).join(',');const bucket=grid.get(k)??[];bucket.push(p);grid.set(k,bucket);}return {v,rgb,samples,grid};});
 const result=rasters.map(r=>{
  const rgb=color(r.color),rp=points(r);
  if(!rgb||rp.length<8)return r;
  let best:{id:string;score:number}|undefined;
  for(const g of grids){
   if(!g.rgb||colorDistance(rgb,g.rgb)>90||g.samples.length<3)continue;
   // Compare against densely sampled original vector geometry.
   const matches=rp.filter(p=>{const [x,y]=index(p);for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)if(g.grid.get([x+dx,y+dy].join(','))?.some(q=>Math.hypot(p.x-q.x,p.y-q.y)<cell))return true;return false;}).length/rp.length;
   if(matches>.85&&(!best||matches>best.score))best={id:g.v.id,score:matches};
  }
  return best?{...r,duplicateOf:best.id}:r;
 });
 return [...vectors,...result];
}
/** Read a coloured legend swatch just left of a nonnumeric label.
 * Same-colour competing curves intentionally keep their own names. */
export function associateLegends(curves:VectorCurve[],labels:Label[],pixels:Pixels,plot:Plot):VectorCurve[]{
 const candidates=labels.filter(l=>l.text.trim()&&/\p{L}/u.test(l.text)&&l.text.length<90);
 return curves.map(c=>{
  const rgb=color(c.color);if(!rgb||Math.max(...rgb)-Math.min(...rgb)<35)return c;
  const peers=curves.filter(v=>v.id!==c.id&&!v.duplicateOf&&!c.duplicateOf&&color(v.color)&&colorDistance(rgb,color(v.color)!)<50);
  if(peers.length)return c;
  const scored=candidates.map(l=>{
   let matches=0,total=0;
   for(let dx=.018;dx<=.065;dx+=.004)for(let dy=-.008;dy<=.008;dy+=.004){
    const p={x:l.x-dx,y:l.y+dy};if(p.x<0||p.y<0||p.y>1)continue;
    total++;if(colorDistance(pickRgb(pixels,p),rgb)<70)matches++;
   }
   return {l,score:total?matches/total:0};
  }).filter(v=>v.score>.13&&v.l.x>=plot.left&&v.l.y>=plot.top-.06).sort((a,b)=>b.score-a.score);
  return scored.length&&(!scored[1]||scored[0].score>scored[1].score+.08)?{...c,name:scored[0].l.text}:c;
 });
}
