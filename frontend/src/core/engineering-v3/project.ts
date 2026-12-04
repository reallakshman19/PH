import type {RegionResult,RegionProfile,Route} from './contracts';
import {reconstructRegion} from './reconstruct';
export interface V3Region {result:RegionResult; edits:Readonly<Record<string,Partial<Pick<Route,'curve'|'graphicalWidthPt'>>>>}
export interface V3Project {regions:Readonly<Record<string,V3Region>>}
export const emptyProject=():V3Project=>({regions:{}});
export function regionKey(result:RegionResult):string{
  const {input}=result.acquired;return JSON.stringify([input.documentId,input.region.id]);
}
export function putRegion(project:V3Project,result:RegionResult):V3Project{
  const key=regionKey(result);
  // Keep manually edited derived routes separately from acquisition.
  return {regions:{...project.regions,[key]:{result,edits:project.regions[key]?.edits??{}}}};
}
export function reprocess(project:V3Project,key:string,profile:RegionProfile):V3Project{
  const region=project.regions[key];return region?putRegion(project,reconstructRegion(region.result.acquired,profile)):project;
}
export function editRoute(project:V3Project,key:string,id:string,patch:V3Region['edits'][string]):V3Project{
  const region=project.regions[key];if(!region)return project;
  return {regions:{...project.regions,[key]:{...region,edits:{...region.edits,[id]:{...region.edits[id],...patch}}}}};
}
export function regionRoutes(region:V3Region):Route[]{return region.result.routes.map(r=>({...r,...region.edits[r.id]}));}
