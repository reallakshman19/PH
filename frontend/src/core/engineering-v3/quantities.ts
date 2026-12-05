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
export interface QuantitySummary {items:QuantityItem[];groups:QuantityGroup[];knownPipeLengthMm:number;projectedPipeLengthMm:number;unknownPipeLengthCount:number;mergedViewCount?:number;identityNotes?:string[]}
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
        if(positive(written))item.lengthMm=positive(projected)?projected:written;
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
    const a=i.attributes,key=JSON.stringify([i.kind,a.lineTag??null,a.boreMm??null,a.outsideDiameterMm??null,a.wallThicknessMm??null,a.endOutsideDiameterMm??null,a.endWallThicknessMm??null,a.material??null,a.rating??null]);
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
/** Merge only explicit physical component identities, never ordinary line tags.
 * Conflicting observations remain editable in their source regions. Do not sum or
 * average contradictory physical quantities for the same component. */
export function deduplicatePhysicalItems(items:readonly QuantityItem[]):QuantitySummary{
  const groups=new Map<string,QuantityItem[]>(),out:QuantityItem[]=[],notes:string[]=[];
  for(const item of items){
    const id=item.attributes.physicalId?.trim();
    if(!id){out.push(item);continue;}
    const group=groups.get(id)??[];group.push(item);groups.set(id,group);
  }
  let merged=0;
  const fields=['lineTag','boreMm','outsideDiameterMm','wallThicknessMm','endOutsideDiameterMm','endWallThicknessMm','material','rating'] as const;
  for(const [id,group] of groups){
    if(group.length===1){out.push(group[0]);continue;}
    const kinds=new Set(group.map(i=>i.kind));
    if(kinds.size!==1){
      notes.push(id+': different component types; observations counted separately.');
      out.push(...group);continue;
    }
    const attrs:RouteAttributes={physicalId:id};
    for(const field of fields){
      const values=[...new Set(group.map(i=>i.attributes[field]).filter(v=>v!==undefined))];
      if(values.length===1)Object.assign(attrs,{[field]:values[0]});
      else if(values.length>1)notes.push(id+': conflicting '+field+' observations.');
    }
    const lengths=group.flatMap(i=>i.lengthMm===undefined?[]:[i.lengthMm]);
    const length=lengths.length&&Math.max(...lengths)-Math.min(...lengths)<=.01?lengths[0]:undefined;
    if(lengths.length&&length===undefined)notes.push(id+': conflicting physical lengths; quantity left unspecified.');
    // Projected lengths in different views are not interchangeable.
    const projected=length===undefined&&!lengths.length?Math.max(0,...group.map(i=>i.projectedLengthMm??0))||undefined:undefined;
    const od=attrs.outsideDiameterMm,wt=attrs.wallThicknessMm;
    const metal=group[0].kind==='pipe'&&positive(od)&&positive(wt)&&2*wt<=od&&positive(length)?Math.PI*wt*(od-wt)*length:undefined;
    out.push({...group[0],id:JSON.stringify(['physical',id]),attributes:attrs,count:1,
      routeIds:group.flatMap(i=>i.routeIds),lengthMm:length,projectedLengthMm:projected,metalVolumeMm3:metal});
    merged+=group.length-1;
  }
  return {...summarizeItems(out),mergedViewCount:merged,identityNotes:notes};
}
/** Recompute the edited region's contribution without rebuilding quantities for other regions. */
export class QuantityIndex {
  private readonly regions=new Map<string,QuantitySummary>();
  update(regionId:string,model:EngineeringModel):QuantitySummary{
    const summary=deriveQuantities(model);this.regions.set(regionId,summary);return summary;
  }
  remove(regionId:string):void{this.regions.delete(regionId);}
  get(regionId:string):QuantitySummary|undefined{return this.regions.get(regionId);}
  summary(deduplicate=true):QuantitySummary{
    const items=[...this.regions].flatMap(([regionId,value])=>value.items.map(i=>({...i,id:JSON.stringify([regionId,i.id])})));
    return deduplicate?deduplicatePhysicalItems(items):summarizeItems(items);
  }
}
export function quantitiesCsv(summary:QuantitySummary):string{
  const escape=(v:string|number|undefined)=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const rows:(string|number|undefined)[][]=[['Type','Line tag','Bore (mm)','OD (mm)','Wall (mm)','End OD (mm)','End wall (mm)','Material','Rating','Count','Known pipe length (mm)','Projected length (mm)','Unknown pipe lengths','Pipe metal volume (mm3)']];
  for(const g of summary.groups){
    const a=g.attributes;
    rows.push([g.kind,a.lineTag,a.boreMm,a.outsideDiameterMm,a.wallThicknessMm,a.endOutsideDiameterMm,a.endWallThicknessMm,a.material,a.rating,g.count,g.kind==='pipe'&&g.unknownLengthCount===g.count?undefined:g.lengthMm,g.projectedLengthMm||undefined,g.unknownLengthCount,g.metalVolumeMm3||undefined]);
  }
  return rows.map(r=>r.map(escape).join(',')).join('\r\n');
}
