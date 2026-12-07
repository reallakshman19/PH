import type {EngineeringProjectArchive,ProjectRegion} from '@/core/engineering-v3/projectArchive';
import type {EngineeringData} from '@/core/engineering-workspace/projectCodec';
import type {SourceRegion} from '@/core/engineering-workspace/sourceRegions';

/** Scope external region references explicitly, leaving local route/path IDs
 * intact: the V3 edit document is the owner of that graph. */
function regionRef(key:string):boolean{return key==='regionId'||key==='sourceRegionId'||key==='parentRegionId'||key==='groupId';}
function regionRefs(key:string):boolean{return key==='relatedRegionIds'||key==='primaryRegionIds';}
type MapPage=(old:number)=>number|undefined;
type MapId=(id:string)=>string;
type OwnerContext={mapPage:MapPage;oldPages:ReadonlyMap<string,number>;mapId?:MapId;unresolved:boolean};

function remapOwners(value:unknown,ctx:OwnerContext):unknown{
  if(value===null||typeof value!=='object')return value;
  if(Array.isArray(value)){
    let changed=false;const next=value.map(item=>{const out=remapOwners(item,ctx);changed||=out!==item;return out;});
    return changed?next:value;
  }
  // Do not reconstruct binary payloads or class instances.
  const prototype=Object.getPrototypeOf(value);
  if(prototype!==Object.prototype&&prototype!==null)return value;
  const item=value as Record<string,unknown>;
  let out=item;
  const set=(key:string,next:unknown)=>{if(next===item[key])return;if(out===item)out={...item};out[key]=next;};
  if(typeof item.pageNumber==='number'&&Number.isInteger(item.pageNumber)&&item.pageNumber>0){
    const next=ctx.mapPage(item.pageNumber-1);
    if(next===undefined)ctx.unresolved=true;
    else {set('pageNumber',next+1);if('pageId' in item)set('pageId',undefined);}
  }else if(typeof item.pageIndex==='number'&&Number.isInteger(item.pageIndex)&&item.pageIndex>=0){
    const next=ctx.mapPage(item.pageIndex);
    if(next===undefined)ctx.unresolved=true;
    else {set('pageIndex',next);if('pageId' in item)set('pageId',undefined);}
  }else if(typeof item.pageId==='string'&&item.pageId){
    const original=ctx.oldPages.get(item.pageId);
    const next=original===undefined?undefined:ctx.mapPage(original);
    if(next===undefined)ctx.unresolved=true;
    else {set('pageId',undefined);set('pageNumber',next+1);}
  }
  for(const [key,entry] of Object.entries(item)){
    if(key==='pageNumber'||key==='pageIndex'||key==='pageId')continue;
    if(ctx.mapId&&regionRef(key)&&typeof entry==='string')set(key,ctx.mapId(entry));
    else if(ctx.mapId&&regionRefs(key)&&Array.isArray(entry))set(key,entry.map(id=>typeof id==='string'?ctx.mapId!(id):id));
    else set(key,remapOwners(entry,ctx));
  }
  return out;
}
const keyFor=(row:ProjectRegion)=>{const {revision,region}=row.document.base.acquired.input;return JSON.stringify([revision,region.id,region.rect]);};

export function remapV3Archive(archive:EngineeringProjectArchive|undefined,fingerprint:string,mapPage:MapPage,warnings:string[],mapId?:MapId):EngineeringProjectArchive|undefined{
  if(!archive)return undefined;
  const oldPages=new Map<string,number>();
  for(const row of archive.regions){const region=row.document.base.acquired.input.region;if(region.pageId)oldPages.set(region.pageId,region.pageNumber-1);}
  const regions:ProjectRegion[]=[];
  for(const row of archive.regions){
    const input=row.document.base.acquired.input;
    if(mapPage(input.region.pageNumber-1)===undefined)continue;
    const ctx:OwnerContext={mapPage,oldPages,mapId,unresolved:false};
    const mapped=remapOwners(row.document,ctx) as ProjectRegion['document'];
    // A cross-page dependency with no surviving owner must not be rebound to
    // an unrelated sheet. Keep this region in its original recovery archive.
    if(ctx.unresolved){warnings.push('Canvas V3 region '+input.region.name+' has a dependency outside the selected pages; original region retained separately.');continue;}
    const mappedInput=mapped.base.acquired.input;
    const region={...mappedInput.region,id:mapId?mapId(mappedInput.region.id):mappedInput.region.id};
    const document={...mapped,base:{...mapped.base,acquired:{...mapped.base.acquired,input:{...mappedInput,documentId:fingerprint,region}}}};
    const next={key:'',document};next.key=keyFor(next);regions.push(next);
  }
  return {version:1,documentId:fingerprint,regions};
}
function namespaceRegion(region:SourceRegion,id:MapId):SourceRegion{
  const ctx:OwnerContext={mapPage:index=>index,oldPages:new Map(),mapId:id,unresolved:false};
  const mapped=remapOwners(region,ctx) as SourceRegion;
  return {...mapped,id:id(region.id)};
}
export function mergeEngineeringData(base:EngineeringData|undefined,donor:EngineeringData|undefined,id:MapId,warnings:string[]):EngineeringData|undefined{
  if(!base&&!donor)return undefined;
  if(!donor)return base;
  base=base??{objects:[],calibrations:{}};
  const basePages=new Set([...base.objects.map(value=>value.pageNumber),...(base.regions??[]).map(value=>value.pageNumber),...Object.keys(base.calibrations).map(Number)]);
  const donorRegions=(donor.regions??[]).filter(region=>!basePages.has(region.pageNumber));
  const donorRegionIds=new Set(donorRegions.map(region=>region.id));
  const groups=(donor.recognitionGroups??[]).filter(group=>group.primaryRegionIds.every(value=>donorRegionIds.has(value))&&group.relatedRegions.every(value=>donorRegionIds.has(value.regionId)));
  if(donorRegions.length!==(donor.regions?.length??0)||donor.objects.some(value=>basePages.has(value.pageNumber))||groups.length!==(donor.recognitionGroups?.length??0))warnings.push('Overlapping or incomplete engineering dependencies remain in the original donor project.');
  return {objects:[...base.objects,...donor.objects.filter(value=>!basePages.has(value.pageNumber)).map(value=>({...value,id:'eng-'+id(value.id)}))],calibrations:{...Object.fromEntries(Object.entries(donor.calibrations).filter(([page])=>!basePages.has(Number(page)))),...base.calibrations},
    regions:[...(base.regions??[]),...donorRegions.map(region=>namespaceRegion(region,id))],
    recognitionGroups:[...(base.recognitionGroups??[]),...groups.map(group=>({...group,id:id(group.id),primaryRegionIds:group.primaryRegionIds.map(id),relatedRegions:group.relatedRegions.map(relation=>({...relation,id:relation.id?id(relation.id):undefined,regionId:id(relation.regionId)}))}))]};
}
export function mergeV3Archives(base:EngineeringProjectArchive|undefined,donor:EngineeringProjectArchive|undefined,fingerprint:string,id:MapId,warnings:string[]):EngineeringProjectArchive|undefined{
  const left=base?.documentId===fingerprint?base:remapV3Archive(base,fingerprint,index=>index,warnings);
  const right=remapV3Archive(donor,fingerprint,index=>index,warnings,id);
  if(!left&&!right)return undefined;
  return {version:1,documentId:fingerprint,regions:[...(left?.regions??[]),...(right?.regions??[])]};
}
