import {transformOcrPageResult,transformRectForRotation} from '@/core/ocr/ocrPageAnchor';
import {detachChartLocations} from '@/core/chart/chartCodec';
import {createOcrProjectPayload} from '@/core/ocr/ocrProjectCodec';
import {rotateEngineeringData} from '@/core/engineering-workspace/revisionGeometry';
import {remapWorkflowProject,type WorkflowProjectDependencies} from './workflowProjectDependencies';

export type WorkflowRotation={pageIndex:number;angle:90|180|270;width:number;height:number};
/** Native OCR boxes stay in PDF user space. Legacy display coordinates use
 * the canonical live OCR transform, including table cells and corrections. */
export function rotateWorkflowProject(project:WorkflowProjectDependencies,rotations:readonly WorkflowRotation[]):WorkflowProjectDependencies{
  if(!rotations.length)return project;
  const byPage=new Map(rotations.map(value=>[value.pageIndex,value]));
  const original=project.ocrProject;
  const nativePages=new Set(original?.result?.pages.filter(page=>page.geometryProvenance==='pdf-user-space-v2').map(page=>page.pageIndex??page.pageNumber-1));
  const ocrProject=original?createOcrProjectPayload({
    documentFingerprint:project.fingerprint,
    result:original.result?{...original.result,pages:original.result.pages.map(page=>{
      const index=page.pageIndex??page.pageNumber-1,rotation=byPage.get(index);
      return rotation?transformOcrPageResult(page,page.pageId,index,rotation.angle,rotation.width,rotation.height):page;
    })}:null,
    corrections:original.corrections.map(item=>{
      const r=byPage.get(item.pageIndex);
      return r&&!nativePages.has(item.pageIndex)?{...item,bbox:transformRectForRotation(item.bbox,r.width,r.height,r.angle)}:item;
    }),
    regions:original.regions.map(item=>{
      const r=byPage.get(item.pageIndex);
      return r?{...item,bbox:item.geometryProvenance==='pdf-user-space-v2'?item.bbox:transformRectForRotation(item.bbox,r.width,r.height,r.angle),...(item.chartDraft?{chartDraft:detachChartLocations(item.chartDraft)}:{})}:item;
    }),
    writerInsertionQueue:{candidates:original.writerInsertionQueue.candidates.filter(item=>!byPage.has(item.element.pageIndex))}
  }):original;
  const engineering=project.engineering,archive=project.engineeringV3;
  const affected=engineering?.objects.some(item=>byPage.has(item.pageNumber-1))||engineering?.regions?.some(item=>byPage.has(item.pageNumber-1))||Object.keys(engineering?.calibrations??{}).some(key=>byPage.has(Number(key)-1))||archive?.regions.some(row=>byPage.has(row.document.base.acquired.input.region.pageNumber-1));
  // Legacy engineering and V3 contain display-space and cross-region evidence.
  // Do not attach old coordinates to a changed view; original recovery remains.
  const mapped=affected?remapWorkflowProject({...project,ocrProject:undefined,engineering:undefined},index=>byPage.has(index)?undefined:index):project;
  const warnings=[...(mapped?.warnings??[])];
  const rotatedEngineering=engineering?rotateEngineeringData(engineering,rotations,warnings):undefined;
  if(archive?.regions.some(row=>byPage.has(row.document.base.acquired.input.region.pageNumber-1)))warnings.push('Rotated Canvas V3 route evidence remains in the original editable project; cross-region geometry requires reconciliation.');
  if(original&&ocrProject&&original.writerInsertionQueue.candidates.length!==ocrProject.writerInsertionQueue.candidates.length)warnings.push('Rotated OCR insertion drafts remain in the original editable project.');
  return {...project,engineering:rotatedEngineering,engineeringV3:mapped?.engineeringV3,ocrProject,warnings:[...new Set(warnings)]};
}
