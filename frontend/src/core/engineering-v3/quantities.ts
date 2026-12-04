import type {EngineeringModel} from './engineering';
import type {ComponentKind} from './components';
import type {RouteAttributes} from './topology';
import {curveLength} from './geometry';
export interface QuantityItem {
  id:string;kind:ComponentKind;routeIds:readonly string[];attributes:RouteAttributes;
  count:number;
  /** Source dimension or complete physical coordinates, never unscaled PDF geometry. */
  lengthMm?:number;
  projectedLengthMm?:number;
  drawingLengthPt?:number;
  /** Pipe metal volume only, with known OD, wall and physical length. */
  metalVolumeMm3?:number;
}
export interface QuantityGroup {
  key:string;kind:ComponentKind;attributes:RouteAttributes;items:string[];
  count:number;lengthMm:number;projectedLengthMm:number;unknownLengthCount:number;metalVolumeMm3:number;
}
export interface QuantitySummary {items:QuantityItem[];groups:QuantityGroup[];knownPipeLengthMm:number;projectedPipeLengthMm:number;unknownPipeLengthCount:number}
const positive=(v:number|undefined):v is number=>v!==undefined&&Number.isFinite(v)&&v>0;
function straightPhysicalLength(model:EngineeringModel,routeId:string):number|undefined{
  const e=model.topology.graph.edges.find(e=>e.routeId===routeId),r=model.result.routes.find(r=>r.id===routeId);
  if(!e||r?.curve.kind!=='line')return;
  const a=model.solved.coordinates[e.start],b=model.solved.coordinates[e.end];
  if(!a||!b||[a.x,a.y,a.z,b.x,b.y,b.z].some(n=>n===undefined||!Number.isFinite(n)))return;
  return Math.hypot(b.x!-a.x!,b.y!-a.y!,b.z!-a.z!);
}
/** Derive engineering quantities once per component. Sheet gaps and graphical stroke widths
 * never become physical lengths or diameters. Unknown length is distinct from zero.
 */
export function deriveQuantities(model:EngineeringModel):QuantitySummary{
  const routes=new Map(model.result.routes.map(r=>[r.id,r])),spatial=new Map(model.spatial.routes.map(r=>[r.routeId,r]));
  const items:QuantityItem[]=[],seen=new Set<string>();
  for(const c of model.components){
    if(seen.has(c.id))continue;seen.add(c.id);
    const item:QuantityItem={id:c.id,kind:c.kind,routeIds:c.routeIds,attributes:{...c.attributes},count:1};
    if(c.kind==='pipe'&&c.routeIds.length===1){
      const id=c.routeIds[0],route=routes.get(id);
      if(route){
        item.drawingLengthPt=curveLength(route.curve);
        const written=model.associated.lengths[id],physical=straightPhysicalLength(model,id),projected=spatial.get(id)?.lengthMm;
        if(positive(written))item.lengthMm=written;
        else if(positive(physical))item.lengthMm=physical;
        else if(positive(projected))item.projectedLengthMm=projected;
        const od=c.attributes.outsideDiameterMm,wt=c.attributes.wallThicknessMm;
        if(positive(od)&&positive(wt)&&2*wt<=od&&positive(item.lengthMm))
          item.metalVolumeMm3=Math.PI*wt*(od-wt)*item.lengthMm;
      }
    }
    items.push(item);
  }
  return summarizeItems(items);
}
export function summarizeItems(items:QuantityItem[]):QuantitySummary{
  const groups=new Map<string,QuantityGroup>();
  for(const i of items){
    const a=i.attributes,key=JSON.stringify([i.kind,a.lineTag??null,a.boreMm??null,a.outsideDiameterMm??null,a.wallThicknessMm??null,a.material??null,a.rating??null]);
    const g=groups.get(key)??{key,kind:i.kind,attributes:{...a},items:[],count:0,lengthMm:0,projectedLengthMm:0,unknownLengthCount:0,metalVolumeMm3:0};
    g.items.push(i.id);g.count+=i.count;g.lengthMm+=i.lengthMm??0;g.projectedLengthMm+=i.projectedLengthMm??0;g.metalVolumeMm3+=i.metalVolumeMm3??0;
    if(i.kind==='pipe'&&i.lengthMm===undefined)g.unknownLengthCount++;
    groups.set(key,g);
  }
  const pipes=items.filter(i=>i.kind==='pipe');
  return {items,groups:[...groups.values()].sort((a,b)=>a.key.localeCompare(b.key)),
    knownPipeLengthMm:pipes.reduce((s,i)=>s+(i.lengthMm??0),0),projectedPipeLengthMm:pipes.reduce((s,i)=>s+(i.projectedLengthMm??0),0),
    unknownPipeLengthCount:pipes.filter(i=>i.lengthMm===undefined).length};
}
/** Recompute the edited region's contribution without rebuilding quantities for other regions. */
export class QuantityIndex {
  private readonly regions=new Map<string,QuantitySummary>();
  update(regionId:string,model:EngineeringModel):QuantitySummary{
    const summary=deriveQuantities(model);this.regions.set(regionId,summary);return summary;
  }
  remove(regionId:string):void{this.regions.delete(regionId);}
  get(regionId:string):QuantitySummary|undefined{return this.regions.get(regionId);}
  summary():QuantitySummary{
    return summarizeItems([...this.regions].flatMap(([regionId,value])=>value.items.map(i=>({...i,id:JSON.stringify([regionId,i.id])}))));
  }
}
export function quantitiesCsv(summary:QuantitySummary):string{
  const escape=(v:string|number|undefined)=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const rows:(string|number|undefined)[][]=[['Type','Line tag','Bore (mm)','OD (mm)','Wall (mm)','Material','Rating','Count','Known pipe length (mm)','Projected length (mm)','Unknown pipe lengths','Pipe metal volume (mm3)']];
  for(const g of summary.groups){
    const a=g.attributes;
    rows.push([g.kind,a.lineTag,a.boreMm,a.outsideDiameterMm,a.wallThicknessMm,a.material,a.rating,g.count,g.kind==='pipe'&&g.unknownLengthCount===g.count?undefined:g.lengthMm,g.projectedLengthMm||undefined,g.unknownLengthCount,g.metalVolumeMm3||undefined]);
  }
  return rows.map(r=>r.map(escape).join(',')).join('\r\n');
}
