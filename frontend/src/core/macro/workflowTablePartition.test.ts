import {describe,it,expect} from 'vitest';
import {sliceFlowTableRows} from './workflowTablePartition';
import type {WriterTableData} from '@/core/writer-v2/types';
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
});
