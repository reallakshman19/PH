import type {WriterTableData,WriterElementV2} from '@/core/writer-v2/types';
import type {WorkflowWriterState} from './workflowWriterState';
import {getWriterTableFlowGroups} from '@/core/writer-v2/export/writerTableFlowAllocator';
import {pdfLib} from '@/core/pdf/lazyPdfLib';
import {throwIfAborted} from '@/core/cancellation/operationCancellation';

/** Slice only complete vertical-merge groups. The layout allocator is the
 * source of row membership; never estimate it from the number of pages. */
export function sliceFlowTableRows(table:WriterTableData,ranges:readonly {start:number;end:number}[]):WriterTableData{
  const groups=getWriterTableFlowGroups(table);
  const selected:number[]=[];
  for(const range of ranges){
    if(range.start>=range.end||!groups.some(g=>g.start===range.start)||!groups.some(g=>g.end===range.end))throw Error('Selected table rows cut a merged cell.');
    for(let i=range.start;i<range.end;i++)selected.push(i);
  }
  if(new Set(selected).size!==selected.length)throw Error('Overlapping table row selections.');
  const target=new Map(selected.map((row,index)=>[row,index]));
  const rows=selected.map(row=>({...table.rows[row],cells:table.rows[row].cells.map(cell=>{
    if(!cell.mergedInto)return {...cell};
    const master=target.get(cell.mergedInto.rowIndex);
    if(master===undefined)throw Error('Selected table rows omit a merged-cell master.');
    return {...cell,mergedInto:{...cell.mergedInto,rowIndex:master}};
  })}));
  const next={...table,rows};
  if(rows.length)getWriterTableFlowGroups(next);
  return next;
}
type FlowPlan=NonNullable<Awaited<ReturnType<typeof import('@/core/writer-v2/export/flattenedPdfExport').planExistingPdfWriterFlow>>>;
async function measureWorkflowTable(bytes:Uint8Array,writer:WorkflowWriterState,signal?:AbortSignal):Promise<FlowPlan|undefined>{
  throwIfAborted(signal,'partition Writer table');
  const stories=writer.elements.filter(e=>e.pdfFlowSlots!==undefined&&!e.hidden);
  const story=stories[0];
  if(stories.length!==1||story.type!=='tableBox'||!story.tableData)return undefined;
  const [{PDFDocument},{planExistingPdfWriterFlow}]=await Promise.all([pdfLib(),import('@/core/writer-v2/export/flattenedPdfExport')]);
  const source=await PDFDocument.load(bytes,{updateMetadata:false});
  const plan=await planExistingPdfWriterFlow(source,writer.elements);
  throwIfAborted(signal,'partition Writer table');
  if(!plan||plan.story.id!==story.id||plan.fragments.some(f=>f.table?.data.recoveredTopology))return undefined;
  return plan;
}
/** The production PDF layout plan owns the row ranges and approved boxes.
 * Reconstruct a smaller editable story on the selected source pages before
 * the ordinary occurrence remap. No mutation of the original story. */
function selectPartition(plan:FlowPlan,writer:WorkflowWriterState,pages:readonly number[]):WorkflowWriterState{
  const story=plan.story;
  const order=new Map(pages.map((index,ordinal)=>[index,ordinal]));
  const frames=plan.fragments.filter(f=>!f.appended&&f.table&&order.has(f.pageIndex)).sort((a,b)=>order.get(a.pageIndex)!-order.get(b.pageIndex)!);
  const ordinary=writer.elements.filter(e=>e.id!==story.id);
  if(!frames.length)return {...writer,elements:ordinary,fallback:undefined};
  const tableData=sliceFlowTableRows(story.tableData!,frames.map(f=>({start:f.table!.start,end:f.table!.end})));
  const first=frames[0];
  const fragment:WriterElementV2={...story,pageIndex:first.pageIndex,pageId:undefined,rect:{...first.approved},tableData,pdfFlowBasis:{...first.basis},pdfFlowSlots:frames.slice(1).map(f=>({pageIndex:f.pageIndex,pageId:'workflow-page-'+f.pageIndex,rect:{...f.approved},basis:{...f.basis}})),flowToPages:undefined};
  return {...writer,elements:[...ordinary,fragment],fallback:undefined};
}
export async function partitionWorkflowTable(bytes:Uint8Array,writer:WorkflowWriterState,pages:readonly number[],signal?:AbortSignal):Promise<WorkflowWriterState|undefined>{
  const plan=await measureWorkflowTable(bytes,writer,signal);
  return plan?selectPartition(plan,writer,pages):undefined;
}
/** Measure once, partition both sides, and prove every source row has exactly
 * one owner. Generated overflow pages require the existing full-source
 * recovery path because they have no native page occurrence. */
export async function partitionWorkflowTablePair(bytes:Uint8Array,writer:WorkflowWriterState,pages:readonly number[],count:number,signal?:AbortSignal):Promise<{selected:WorkflowWriterState;remaining:WorkflowWriterState}|undefined>{
  const selected=new Set(pages);
  if(!selected.size||selected.size>=count||selected.size!==pages.length)return undefined;
  const plan=await measureWorkflowTable(bytes,writer,signal);
  if(!plan||plan.remainingLines||plan.unplacedRows||plan.fragments.some(f=>f.appended&&f.table))return undefined;
  const remaining=Array.from({length:count},(_,index)=>index).filter(index=>!selected.has(index));
  const a=selectPartition(plan,writer,pages),b=selectPartition(plan,writer,remaining);
  const rowIds=(value:WorkflowWriterState)=>value.elements.find(e=>e.id===plan.story.id)?.tableData?.rows.map(row=>row.id)??[];
  const actual=[...rowIds(a),...rowIds(b)].sort(),expected=plan.story.tableData!.rows.map(row=>row.id).sort();
  if(actual.length!==expected.length||actual.some((id,index)=>id!==expected[index]))return undefined;
  return {selected:a,remaining:b};
}
