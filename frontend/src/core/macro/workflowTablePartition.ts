import type {WriterTableData,WriterElementV2} from '@/core/writer-v2/types';
import type {WorkflowWriterState} from './workflowWriterState';
import {getWriterTableFlowGroups} from '@/core/writer-v2/export/writerTableFlowAllocator';
import {pdfLib} from '@/core/pdf/lazyPdfLib';
import {sliceRichFlowSource} from '@/core/writer-v2/export/richTextRenderer';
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
async function measureWorkflowStories(bytes:Uint8Array,writer:WorkflowWriterState,signal?:AbortSignal):Promise<FlowPlan[]|undefined>{
  throwIfAborted(signal,'partition Writer stories');
  const stories=writer.elements.filter(e=>e.pdfFlowSlots!==undefined&&!e.hidden);
  if(!stories.length||stories.some(story=>!['tableBox','richTextBox','richNote'].includes(story.type)||(story.type==='tableBox'&&!story.tableData)))return undefined;
  const [{PDFDocument},{planExistingPdfWriterFlows}]=await Promise.all([pdfLib(),import('@/core/writer-v2/export/flattenedPdfExport')]);
  const source=await PDFDocument.load(bytes,{updateMetadata:false});
  const plans=await planExistingPdfWriterFlows(source,writer.elements);
  throwIfAborted(signal,'partition Writer stories');
  if(plans.length!==stories.length||plans.some(plan=>plan.remainingLines||plan.unplacedRows||plan.fragments.some(f=>f.appended||f.table?.data.recoveredTopology)))return undefined;
  return plans;
}
/** The production PDF layout plan owns the row ranges and approved boxes.
 * Reconstruct a smaller editable story on the selected source pages before
 * the ordinary occurrence remap. No mutation of the original story. */
function selectPartition(plan:FlowPlan,writer:WorkflowWriterState,pages:readonly number[]):WorkflowWriterState{
  const story=plan.story;
  const order=new Map(pages.map((index,ordinal)=>[index,ordinal]));
  const frames=plan.fragments.filter(f=>!f.appended&&(story.type==='tableBox'?!!f.table:f.parts.length>0)&&order.has(f.pageIndex)).sort((a,b)=>order.get(a.pageIndex)!-order.get(b.pageIndex)!);
  const ordinary=writer.elements.filter(e=>e.id!==story.id);
  if(!frames.length)return {...writer,elements:ordinary,fallback:undefined};
  let content:Partial<WriterElementV2>;
  if(story.type==='tableBox')content={tableData:sliceFlowTableRows(story.tableData!,frames.map(f=>({start:f.table!.start,end:f.table!.end})))};
  else{
    const ids=richFlowBlockIndices(plan,pages);
    if(!ids)throw Error('Selected pages cut an original rich-text block.');
    const sliced=sliceRichFlowSource(story.editorStateJson,ids);
    if(!sliced)throw Error('Rich-text source block mapping unavailable.');
    content={editorStateJson:sliced.editorStateJson,plainText:sliced.plainText};
  }
  const first=frames[0];
  const fragment:WriterElementV2={...story,pageIndex:first.pageIndex,pageId:undefined,rect:{...first.approved,...(story.type==='tableBox'?{}:{width:first.rect.width})},...content,pdfFlowBasis:{...first.basis},pdfFlowSlots:frames.slice(1).map(f=>({pageIndex:f.pageIndex,pageId:'workflow-page-'+f.pageIndex,rect:{...f.approved,...(story.type==='tableBox'?{}:{width:f.rect.width})},basis:{...f.basis}})),flowToPages:undefined};
  return {...writer,elements:[...ordinary,fragment],fallback:undefined};
}
/** A source block may span several continuation pages. It belongs to a
 * partition only if every measured piece is on that side of the split. */
function richFlowBlockIndices(plan:FlowPlan,pages:readonly number[]):number[]|undefined{
  if(plan.remainingLines||plan.fragments.some(frame=>frame.appended))return undefined;
  const owners=new Map<number,Set<number>>();
  for(const frame of plan.fragments)for(const part of frame.parts){
    if(part.sourceBlockIndex===undefined)return undefined;
    const set=owners.get(part.sourceBlockIndex)??new Set<number>();set.add(frame.pageIndex);owners.set(part.sourceBlockIndex,set);
  }
  const source=sliceRichFlowSource(plan.story.editorStateJson,[]);
  if(!source||owners.size!==source.blockCount)return undefined;
  const selected=new Set(pages),result:number[]=[];
  for(let i=0;i<source.blockCount;i++){
    const set=owners.get(i);if(!set?.size)return undefined;
    const inside=[...set].filter(page=>selected.has(page)).length;
    if(inside&&inside!==set.size)return undefined;
    if(inside)result.push(i);
  }
  // Rich flow uses source paragraph order, not arbitrary reordered output
  // page order. Reordered selections retain the existing recovery behavior.
  if(pages.some((page,index)=>index>0&&page<=pages[index-1]))return undefined;
  return result;
}
export async function partitionWorkflowTable(bytes:Uint8Array,writer:WorkflowWriterState,pages:readonly number[],signal?:AbortSignal):Promise<WorkflowWriterState|undefined>{
  const plans=await measureWorkflowStories(bytes,writer,signal);
  if(!plans)return undefined;
  let result=writer;
  for(const plan of plans){
    if(plan.story.type!=='tableBox'&&!richFlowBlockIndices(plan,pages))return undefined;
    result=selectPartition(plan,result,pages);
  }
  return result;
}
/** Measure once, partition both sides, and prove every source row has exactly
 * one owner. Generated overflow pages require the existing full-source
 * recovery path because they have no native page occurrence. */
export async function partitionWorkflowTablePair(bytes:Uint8Array,writer:WorkflowWriterState,pages:readonly number[],count:number,signal?:AbortSignal):Promise<{selected:WorkflowWriterState;remaining:WorkflowWriterState}|undefined>{
  const selected=new Set(pages);
  if(!selected.size||selected.size>=count||selected.size!==pages.length)return undefined;
  const plans=await measureWorkflowStories(bytes,writer,signal);
  if(!plans)return undefined;
  const remaining=Array.from({length:count},(_,index)=>index).filter(index=>!selected.has(index));
  let a=writer,b=writer;
  for(const plan of plans){
    if(plan.story.type!=='tableBox'){
      const aIds=richFlowBlockIndices(plan,pages),bIds=richFlowBlockIndices(plan,remaining);
      if(!aIds||!bIds)return undefined;
      const source=sliceRichFlowSource(plan.story.editorStateJson,[]);
      if(!source||aIds.length+bIds.length!==source.blockCount)return undefined;
      a=selectPartition(plan,a,pages);b=selectPartition(plan,b,remaining);
    }else{
      a=selectPartition(plan,a,pages);b=selectPartition(plan,b,remaining);
      const rowIds=(value:WorkflowWriterState)=>value.elements.find(e=>e.id===plan.story.id)?.tableData?.rows.map(row=>row.id)??[];
      const actual=[...rowIds(a),...rowIds(b)].sort(),expected=plan.story.tableData!.rows.map(row=>row.id).sort();
      if(actual.length!==expected.length||actual.some((id,index)=>id!==expected[index]))return undefined;
    }
  }
  return {selected:a,remaining:b};
}
