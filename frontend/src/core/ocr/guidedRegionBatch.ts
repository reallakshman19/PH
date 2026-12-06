import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { requiresRegionWordReview } from './guidedRegionGeometry';
import type { GuidedRegionOcrResult } from './guidedRegionOcr';
import type { VerifiedTableCell } from './verified-table/verifiedTableTypes';

export const REGION_BATCH_MAX_ITEMS=5;
export const REGION_BATCH_MAX_PREVIEW_BYTES=24*1024*1024;

export function guidedTableCellNeedsReview(cell:VerifiedTableCell,native?:string) {
  return cell.status==='review-required'||cell.status==='unread'
    || (native!==undefined&&cell.text.trim()!==native.trim())
    || (Boolean(cell.text.trim())&&requiresRegionWordReview({text:cell.text,confidence:1}));
}

export function summarizeGuidedPreview(result:GuidedRegionOcrResult) {
  if(result.kind==='text'){
    const flagged=result.words.filter(requiresRegionWordReview).length;
    if(result.processing?.content==='equation') {
      return {flagged,needsReview:true,detail:'Equation needs LaTeX review'};
    }
    const needsReview=flagged>0||result.incomplete||result.words.length===0;
    return {flagged,needsReview,detail:result.words.length===0?'No text found':
      result.incomplete?'OCR incomplete':`${result.words.length} words · ${flagged} flagged`};
  }
  if(!result.table){
    const recovered=result.nativeTable??result.recoveredTable;
    if(!recovered)return {flagged:0,needsReview:true,detail:'No reliable ruled grid'};
    const cells=recovered.rows.flatMap(row=>row.cells);
    const flagged=cells.filter(cell=>cell.text&&requiresRegionWordReview(cell)).length;
    return {flagged,needsReview:flagged>0||!!result.recoveredTable,
      detail:`${cells.length} cells · ${result.nativeTable?'PDF grid':'OCR draft'}`};
  }
  const cells=result.table.rows.flat();
  const flagged=cells.filter(cell=>guidedTableCellNeedsReview(cell,result.nativeByCell.get(cell.id))).length;
  return {flagged,needsReview:flagged>0||result.table.recognitionStatus!=='complete',
    detail:`${cells.length} cells · ${flagged} flagged`};
}

export type GuidedBatchStatus='queued'|'reading'|'ready'|'failed'|'cancelled'|'stale';
export type GuidedBatchRow={region:SourceRegion;status:GuidedBatchStatus;result?:GuidedRegionOcrResult;detail?:string};

export async function runGuidedRegionBatch(input:{
  regions:readonly SourceRegion[];signal:AbortSignal;isCurrent:()=>boolean;
  read:(region:SourceRegion,signal:AbortSignal)=>Promise<GuidedRegionOcrResult>;
  onUpdate:(rows:readonly GuidedBatchRow[])=>void;
}) {
  const {regions,signal,isCurrent,read,onUpdate}=input;
  if(!regions.length||regions.length>REGION_BATCH_MAX_ITEMS||new Set(regions.map(r=>r.id)).size!==regions.length) {
    throw new Error(`Select 1 to ${REGION_BATCH_MAX_ITEMS} different source regions.`);
  }
  let rows:readonly GuidedBatchRow[]=regions.map(region=>({region,status:'queued'}));
  let allocated=0;
  const update=(index:number,row:GuidedBatchRow)=>{
    rows=rows.map((entry,i)=>i===index?row:entry);onUpdate(rows);
  };
  const stop=()=>{
    if(!isCurrent()){
      // The saved source changed. Discard even already-read previews.
      rows=rows.map(({region})=>({region,status:'stale',detail:'Source PDF or a saved region changed.'}));
    } else {
      rows=rows.map(row=>row.status==='queued'||row.status==='reading'?{region:row.region,status:'cancelled'}:row);
    }
    onUpdate(rows);return rows;
  };
  onUpdate(rows);
  for(const [i,region] of regions.entries()){
    if(signal.aborted||!isCurrent())return stop();
    update(i,{region,status:'reading'});
    try{
      if(signal.aborted||!isCurrent())return stop();
      const result=await raceWithAbort(read(region,signal),signal,'read a selected source region');
      if(signal.aborted||!isCurrent())return stop();
      if(allocated+result.sourceImage.byteLength>REGION_BATCH_MAX_PREVIEW_BYTES){
        update(i,{region,status:'failed',detail:'Batch preview memory limit reached. Review this region individually.'});
        continue;
      }
      allocated+=result.sourceImage.byteLength;
      update(i,{region,status:'ready',result});
    }catch(error){
      if(signal.aborted||!isCurrent())return stop();
      update(i,{region,status:'failed',detail:error instanceof Error?error.message:'This region could not be read.'});
    }
  }
  return rows;
}
