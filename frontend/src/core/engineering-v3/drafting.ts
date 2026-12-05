import type {Point2D} from '../cad-geometry/types';
import type {AcquiredRegion,CurvePiece,RegionProfile} from './contracts';
import {dimensionTexts,parseLengthMm} from './dimensions';
import {dist,dot,sub} from './geometry';
type LinePiece=CurvePiece&{curve:{kind:'line';line:{a:Point2D;b:Point2D}}};
const line=(p:CurvePiece):p is LinePiece=>p.curve.kind==='line';
const layerDrafting=(layer:string|undefined)=>!!layer&&/(?:^|[-_ .])(?:dims?|dimension(?:s|ing)?|leaders?|notes?|hatch(?:ing)?|text|border|titleblock)(?:$|[-_ .])/i.test(layer);
/** Identify drafting geometry before OD matching. Source geometry is retained, and the
 * Include drafting option can run the same reconstruction over all paths. Uncertain
 * unlayered linework stays eligible rather than being deleted on appearance alone. */
export function separateDrafting(acquired:AcquiredRegion,pieces:readonly CurvePiece[],profile:RegionProfile):Set<string>{
  if(profile.drafting==='include')return new Set();
  const drafting=new Set(pieces.filter(p=>layerDrafting(p.layer)).map(p=>p.id));
  const labels=dimensionTexts({acquired,profile,routes:[],remainingPathIds:[],notes:[]})
    .filter(t=>parseLengthMm(t.text)!==undefined);
  if(!labels.length)return drafting;
  const lines=pieces.filter(line).filter(p=>!p.clipped&&!p.closed);
  const tol=Math.max(.2,profile.tolerancePt*2),size=12;
  const bins=new Map<string,{p:LinePiece;at:Point2D;other:Point2D}[]>();
  const key=(x:number,y:number)=>x+','+y,cell=(n:number)=>Math.floor(n/size);
  for(const p of lines)for(const [at,other] of [[p.curve.line.a,p.curve.line.b],[p.curve.line.b,p.curve.line.a]]){
    const k=key(cell(at.x),cell(at.y)),bucket=bins.get(k)??[];bucket.push({p,at,other});bins.set(k,bucket);
  }
  function nearby(at:Point2D){
    const out:{p:LinePiece;at:Point2D;other:Point2D}[]=[];
    const n=Math.ceil(tol/size);
    for(let x=-n;x<=n;x++)for(let y=-n;y<=n;y++)for(const e of bins.get(key(cell(at.x)+x,cell(at.y)+y))??[])if(dist(at,e.at)<=tol)out.push(e);
    return out;
  }
  const labelBins=new Map<string,typeof labels>();
  for(const l of labels){const k=key(cell(l.center.x),cell(l.center.y)),b=labelBins.get(k)??[];b.push(l);labelBins.set(k,b);}
  for(const p of lines){
    if(drafting.has(p.id))continue;
    const {a,b}=p.curve.line,len=dist(a,b);if(len<8*tol)continue;
    const u={x:(b.x-a.x)/len,y:(b.y-a.y)/len},n={x:-u.y,y:u.x};
    // Restrict numeric labels to the middle of this candidate dimension line.
    let hasLabel=false;
    const mid={x:(a.x+b.x)/2,y:(a.y+b.y)/2},radius=12;
    for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(const l of labelBins.get(key(cell(mid.x)+x,cell(mid.y)+y))??[]){
      const d=sub(l.center,a),t=dot(d,u);
      if(t>len*.25&&t<len*.75&&Math.abs(dot(d,n))<=radius&&dist(l.center,mid)<=radius){hasLabel=true;break;}
    }
    if(!hasLabel)continue;
    const witnesses=(at:Point2D)=>nearby(at).filter(e=>{
      const d=sub(e.other,e.at),l=dist(e.other,e.at);
      return e.p.id!==p.id&&l>3*tol&&l<Math.max(60,len)&&Math.abs(dot(d,u))/l<.15;
    });
    const start=witnesses(a),end=witnesses(b);
    for(const s of start)for(const e of end){
      const ds=dot(sub(s.other,a),n),de=dot(sub(e.other,b),n);
      if(ds*de<=0||Math.abs(ds-de)>Math.max(tol,Math.abs(ds)*.1))continue;
      // A second, thicker, parallel route connecting the witness ends distinguishes a
      // dimension witness from two adjacent pipes or an undimensioned U shape.
      const target=nearby(s.other).find(q=>q.p.id!==s.p.id&&q.p.id!==e.p.id&&q.p.id!==p.id
        &&dist(q.other,e.other)<=2*tol&&q.p.strokeWidth>p.strokeWidth*1.25);
      if(!target)continue;
      drafting.add(p.id);drafting.add(s.p.id);drafting.add(e.p.id);
    }
  }
  return drafting;
}
