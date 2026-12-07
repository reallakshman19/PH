import {describe,it,expect} from 'vitest';
import {sliceFlowTableRows,partitionWorkflowTablePair} from './workflowTablePartition';
import {PDFDocument} from 'pdf-lib';
import {readPdfFlowPageBasis} from '@/core/writer-v2/export/pdfFlowPageBasis';
import type {WriterElementV2,WriterTableData} from '@/core/writer-v2/types';
const table:WriterTableData={columns:[{id:'c'}],rows:[
  {id:'a',cells:[{id:'a1',text:'First'}]},
  {id:'b',cells:[{id:'b1',text:'Merged',rowSpan:2}]},
  {id:'c',cells:[{id:'c1',text:'',mergedInto:{rowIndex:1,columnIndex:0}}]},
  {id:'d',cells:[{id:'d1',text:'Last'}]},
]};
describe('editable table continuation selection',()=>{
  it('preserves complete merged cells and rewrites the master row index',()=>{
    const sliced=sliceFlowTableRows(table,[{start:1,end:3}]);
    expect(sliced.rows.map(row=>row.id)).toEqual(['b','c']);
    expect(sliced.rows[1].cells[0].mergedInto?.rowIndex).toBe(0);
    expect(table.rows[2].cells[0].mergedInto?.rowIndex).toBe(1);
  });
  it('combines nonadjacent complete row groups without introducing rows',()=>{
    expect(sliceFlowTableRows(table,[{start:0,end:1},{start:3,end:4}]).rows.map(row=>row.id)).toEqual(['a','d']);
  });
  it('does not split a vertical merged cell',()=>expect(()=>sliceFlowTableRows(table,[{start:2,end:3}])).toThrow(/merged cell/));
  it('partitions multiple independently editable source stories without losing rich editor nodes',async()=>{
    const doc=await PDFDocument.create(),first=doc.addPage([400,500]),second=doc.addPage([400,500]);
    const make=async(id:string,pageIndex:number,page:typeof first,text:string):Promise<WriterElementV2>=>({
      id,pageIndex,pageId:id+'-page',type:'richNote',documentFingerprint:'source',rect:{x:20,y:40,width:320,height:180},
      style:{zIndex:pageIndex,fontSize:12,padding:0},createdAt:'',updatedAt:'',hidden:false,locked:false,
      plainText:text,editorStateJson:JSON.stringify({root:{type:'root',version:1,children:[{type:'paragraph',version:1,children:[{type:'text',version:1,text,format:1}]}]}}),
      pdfFlowBasis:await readPdfFlowPageBasis(page),pdfFlowSlots:[],
    });
    const elements=[await make('first',0,first,'FIRST ACTUAL STORY'),await make('second',1,second,'SECOND ACTUAL STORY')];
    const snapshot=JSON.stringify(elements);
    const pair=await partitionWorkflowTablePair(await doc.save(),{elements},[0],2);
    expect(pair).toBeDefined();
    expect(pair?.selected.elements.map(e=>e.id)).toEqual(['first']);
    expect(pair?.remaining.elements.map(e=>e.id)).toEqual(['second']);
    expect(JSON.parse(pair!.selected.elements[0].editorStateJson!).root.children).toEqual(JSON.parse(elements[0].editorStateJson!).root.children);
    expect(JSON.parse(pair!.remaining.elements[0].editorStateJson!).root.children).toEqual(JSON.parse(elements[1].editorStateJson!).root.children);
    expect(JSON.stringify(elements)).toBe(snapshot);
  });
});
