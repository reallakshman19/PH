import type {Point2D} from './types';

export const finitePoint=(p:Point2D)=>Number.isFinite(p.x)&&Number.isFinite(p.y);
export function geometryTolerance(value:number|undefined,fallback:number):number{
  return value!==undefined&&Number.isFinite(value)&&value>=0?value:fallback;
}
/** Distance comparison without rounding coordinates or widening the configured tolerance. */
export function withinPointTolerance(a:Point2D,b:Point2D,tol:number):boolean{
  return finitePoint(a)&&finitePoint(b)&&Math.hypot(a.x-b.x,a.y-b.y)<=tol;
}
/** Mutable point index for incremental endpoint construction. Unsafe cell
 * coordinates use a linear fallback; returned points still undergo exact distance checks.
 */
export class NearbyPointIndex<T>{
  private readonly cells=new Map<string,{point:Point2D;value:T}[]>();
  private readonly entries:{point:Point2D;value:T}[]=[];
  private readonly overflow:{point:Point2D;value:T}[]=[];
  private readonly size:number;
  private readonly tolerance:number;
  constructor(tolerance:number){this.tolerance=geometryTolerance(tolerance,.35);this.size=Math.max(this.tolerance,1e-8);}
  private cell(p:Point2D):[number,number]|undefined{
    const x=Math.floor(p.x/this.size),y=Math.floor(p.y/this.size);
    return Number.isSafeInteger(x)&&Number.isSafeInteger(y)&&Math.abs(x)<Number.MAX_SAFE_INTEGER-2&&Math.abs(y)<Number.MAX_SAFE_INTEGER-2?[x,y]:undefined;
  }
  insert(point:Point2D,value:T):void{
    if(!finitePoint(point))return;
    const e={point,value},c=this.cell(point);this.entries.push(e);
    if(!c){this.overflow.push(e);return;}
    const k=c.join(','),b=this.cells.get(k);if(b)b.push(e);else this.cells.set(k,[e]);
  }
  near(point:Point2D):T[]{
    if(!finitePoint(point))return [];
    const c=this.cell(point),out:T[]=[];
    const add=(entries:readonly {point:Point2D;value:T}[])=>{
      for(const e of entries)if(withinPointTolerance(point,e.point,this.tolerance))out.push(e.value);
    };
    if(!c){add(this.entries);return out;}
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)add(this.cells.get((c[0]+dx)+','+(c[1]+dy))??[]);
    add(this.overflow);return out;
  }
}
