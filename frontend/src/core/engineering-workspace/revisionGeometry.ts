import {mapRecognitionRect,pageRotationMatrix,rotateRecognitionTransform} from './recognitionFrameTransform';
import {remapAfterRotate} from '@/core/annotations/pageRemapper';
import type {EngineeringData,EngineeringObject} from './projectCodec';
import type {SourceRegion,RegionPoint2D,SourceRegionCalibration} from './sourceRegions';
import type {PageGraph,PageNode} from '@/core/pages/types';
import type {WorkflowRotation} from '@/core/macro/workflowProjectRotation';

function point(p:RegionPoint2D,r:WorkflowRotation):RegionPoint2D{
  return r.angle===90?{x:r.height-p.y,y:p.x}:r.angle===180?{x:r.width-p.x,y:r.height-p.y}:{x:p.y,y:r.width-p.x};
}
function direction(p:RegionPoint2D,r:WorkflowRotation):RegionPoint2D{
  const a=point(p,r),b=point({x:0,y:0},r);return {x:a.x-b.x,y:a.y-b.y};
}
function rectangle(rect:SourceRegion['rect'],r:WorkflowRotation){
  const a=point(rect,r),b=point({x:rect.x+rect.width,y:rect.y+rect.height},r);
  return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y)};
}
export function rotateEngineeringData(data:EngineeringData,rotations:readonly WorkflowRotation[],warnings:string[]):EngineeringData{
  if(!rotations.length)return data;
  const byPage=new Map(rotations.map(r=>[r.pageIndex,r]));
  const origins=new Map(data.objects.map(o=>[o.id,o.origin]));
  const objects=remapAfterRotate([...data.objects],[...rotations]).map(o=>({...o,origin:origins.get(o.id)!}) satisfies EngineeringObject);
  const affected=new Set<string>();
  const regions=data.regions?.map(region=>{
    const r=byPage.get(region.pageNumber-1);if(!r)return region;
    affected.add(region.id);
    const rec=region.recognition,advanced=rec?.advanced,axes=advanced?.isoAxes;
    const calibration=region.calibration?region.calibration.map(w=>({...w,span:[point(w.span[0],r),point(w.span[1],r)]})) as unknown as SourceRegionCalibration:undefined;
    return {...region,rect:rectangle(region.rect,r),calibration,
      recognition:rec?{...rec,advanced:advanced?{...advanced,isoAxes:axes?{x:direction(axes.x,r),y:direction(axes.y,r),z:direction(axes.z,r)}:undefined}:undefined}:undefined};
  });
  const originalRegions=new Map(data.regions?.map(region=>[region.id,region]));
  const rotationFor=(id:string)=>{const region=originalRegions.get(id);return region?byPage.get(region.pageNumber-1):undefined;};
  const groups=data.recognitionGroups?.flatMap(group=>{
    if(!group.primaryRegionIds.some(id=>affected.has(id))&&!group.relatedRegions.some(rel=>affected.has(rel.regionId)))return [group];
    const primaries=group.primaryRegionIds.map(rotationFor);
    // One stored relationship is shared by all primaries. If the new frames
    // differ, do not pretend a single offset represents all of them.
    const equivalent=primaries.every(r=>JSON.stringify(r?{...r,pageIndex:0}:null)===JSON.stringify(primaries[0]?{...primaries[0],pageIndex:0}:null));
    if(!equivalent&&group.relatedRegions.some(rel=>rel.transform||rel.scopeRect)){
      warnings.push('Recognition group '+group.name+' has different primary page rotations; original relationship geometry retained in the previous revision.');return [];
    }
    return [{...group,relatedRegions:group.relatedRegions.map(rel=>{
      const source=originalRegions.get(rel.regionId),primary=primaries[0],related=rotationFor(rel.regionId);
      return {...rel,
        scopeRect:rel.scopeRect&&primary?mapRecognitionRect(rel.scopeRect,pageRotationMatrix(primary)):rel.scopeRect,
        transform:rel.transform&&source&&(primary||related)?rotateRecognitionTransform(source.rect,rel.transform,related,primary):rel.transform};
    })}];
  });
  const keptGroups=new Set(groups?.map(g=>g.id));
  return {...data,objects,regions:regions?.map(region=>{
    const rec=region.recognition;if(!rec?.groupId||keptGroups.has(rec.groupId))return region;
    return {...region,recognition:{...rec,groupId:undefined,relatedRegionIds:undefined,parentRegionId:undefined}};
  }),recognitionGroups:groups};
}
export function engineeringPageTransfer(before:PageGraph<PageNode>,after:PageGraph<PageNode>,invalidated:readonly string[]=[]){
  const target=new Map(after.pages.map((p,i)=>[p.pageId,{p,i}]));
  const invalid=new Set(invalidated),mapping:Array<[number,number]>=[],rotations:WorkflowRotation[]=[];
  for(const [i,p] of before.pages.entries()){
    const next=target.get(p.pageId);if(!next||invalid.has(p.pageId)||p.width!==next.p.width||p.height!==next.p.height)continue;
    const angle=((next.p.rotation-p.rotation)%360+360)%360;
    if(angle!==0&&angle!==90&&angle!==180&&angle!==270)continue;
    mapping.push([i,next.i]);
    if(angle)rotations.push({pageIndex:i,angle,width:p.rotation===90||p.rotation===270?p.height:p.width,height:p.rotation===90||p.rotation===270?p.width:p.height});
  }
  return {mapping,rotations};
}
