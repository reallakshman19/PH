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
  const groups=data.recognitionGroups?.filter(g=>!(g.primaryRegionIds.some(id=>affected.has(id))||g.relatedRegions.some(rel=>affected.has(rel.regionId))));
  if(groups?.length!==data.recognitionGroups?.length)warnings.push('Recognition groups touching rotated regions remain in the previous revision; review cross-region transforms.');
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
