import { describe, expect, it } from 'vitest';
import type { WriterElementV2, WriterTableData } from '../types';
import { createRectangularTableSelection, createSingleCellSelection } from './writerTableSelection';
import { insertWriterTableRow, deleteWriterTableRow, insertWriterTableColumn, deleteWriterTableColumn,
  mergeWriterTableCells, splitWriterTableCell, normalizeWriterTableData } from './writerTableStructureActions';
import { updateWriterTableCellText, applyWriterTableCellStyle } from './writerTableStyleActions';

function fixture(): WriterElementV2 {
  return { id:'t', type:'tableBox', documentFingerprint:'d', pageId:'p', pageIndex:0,
    rect:{x:20,y:30,width:300,height:120}, style:{zIndex:0}, createdAt:'2026-12-04',updatedAt:'2026-12-04',hidden:false,locked:false,
    tableData:{hasHeaderRow:true,headerCellStyle:{bold:true},columns:['a','b','c'].map(id=>({id,label:id.toUpperCase(),width:100,style:{padding:3}})),
      rows:['r1','r2','r3'].map((id,r)=>({id,height:30,cells:['a','b','c'].map(c=>({id:c+(r+1),text:c.toUpperCase()+(r+1)}))}))} };
}
const selection = (r0:number,c0:number,r1:number,c1:number) => createRectangularTableSelection({elementId:'t',startRowIndex:r0,startColumnIndex:c0,endRowIndex:r1,endColumnIndex:c1});
function check(data: WriterTableData) {
  const grid = data.rows.map(()=>data.columns.map(()=>'')); const ids = new Set<string>();
  for(const [r,row] of data.rows.entries()){
    expect(row.cells.length).toBe(data.columns.length);
    for(const [c,cell] of row.cells.entries()){
      expect(ids.has(cell.id)).toBe(false); ids.add(cell.id);
      if(cell.mergedInto)continue;
      for(let y=r;y<r+(cell.rowSpan??1);y++)for(let x=c;x<c+(cell.colSpan??1);x++){
        expect(grid[y]?.[x]).toBe('');grid[y][x]=cell.id;
        if(y!==r||x!==c)expect(data.rows[y].cells[x].mergedInto).toEqual({rowIndex:r,columnIndex:c});
      }
    }
  }
  expect(grid.flat().every(Boolean)).toBe(true);
}
describe('Writer commands use shared table topology kernel',()=>{
  it('inserts through and deletes the anchor of a vertical merge',()=>{
    const e=fixture(); e.tableData!.rows[0].cells[0].style={bold:true,borders:{bottom:{style:'double',width:2}}};
    let next=mergeWriterTableCells([e],selection(0,0,1,1)).elements;
    const text=next[0].tableData!.rows[0].cells[0].text;
    next=insertWriterTableRow(next,'t',0,'below').elements;
    let d=next[0].tableData!; check(d);
    expect(d.rows[0].cells[0].rowSpan).toBe(3);
    expect(d.rows[1].cells[1].mergedInto).toEqual({rowIndex:0,columnIndex:0});
    next=deleteWriterTableRow(next,'t',0).elements;d=next[0].tableData!;check(d);
    expect(d.rows[0].cells[0]).toMatchObject({id:'a1',text,rowSpan:2,style:{bold:true,borders:{bottom:{style:'double',width:2}}}});
    expect(next[0].pageId).toBe('p');expect(next[0].rect).toEqual(e.rect);
    expect(d.columns).toEqual(e.tableData!.columns);expect(d.headerCellStyle).toEqual({bold:true});
  });
  it('inserts through a horizontal merge and relocates its anchor on column deletion',()=>{
    let next=mergeWriterTableCells([fixture()],selection(0,0,1,1)).elements;
    const text=next[0].tableData!.rows[0].cells[0].text;
    next=insertWriterTableColumn(next,'t',0,'right').elements;
    check(next[0].tableData!);expect(next[0].tableData!.rows[0].cells[0].colSpan).toBe(3);
    next=deleteWriterTableColumn(next,'t',0).elements;const d=next[0].tableData!;check(d);
    expect(d.rows[0].cells[0]).toMatchObject({id:'a1',text,colSpan:2,rowSpan:2});
    expect(d.columns[1].id).toBe('b');
  });
  it('expands a partial selection across an existing merge and splits through a follower',()=>{
    let next=mergeWriterTableCells([fixture()],selection(0,0,1,1)).elements;
    next=mergeWriterTableCells(next,selection(1,1,2,2)).elements;
    let d=next[0].tableData!;check(d);expect(d.rows[0].cells[0].colSpan).toBe(3);expect(d.rows[0].cells[0].rowSpan).toBe(3);
    expect(d.rows[0].cells[0].text.split('\n').sort()).toEqual(['A1','A2','A3','B1','B2','B3','C1','C2','C3']);
    next=splitWriterTableCell(next,'t',2,2).elements;d=next[0].tableData!;check(d);
    expect(d.rows[0].cells[0].rowSpan).toBeUndefined();
    expect(d.rows[2].cells[2].mergedInto).toBeUndefined();
  });
  it('edits and styles the physical master when a covered position is selected',()=>{
    let next=mergeWriterTableCells([fixture()],selection(0,0,1,1)).elements;
    next=updateWriterTableCellText(next,'t',1,1,'New value').elements;
    next=applyWriterTableCellStyle(next,createSingleCellSelection('t',1,1),{backgroundColor:'#abcdef'}).elements;
    const d=next[0].tableData!;check(d);
    expect(d.rows[0].cells[0]).toMatchObject({text:'New value',style:{backgroundColor:'#abcdef'}});
    expect(d.rows[1].cells[1].text).toBe('');
  });
  it('does not recycle a deleted row, column or cell identity',()=>{
    let next=insertWriterTableRow([fixture()],'t',0,'below').elements;
    const removed=next[0].tableData!.rows[1];
    next=deleteWriterTableRow(next,'t',1).elements;
    next=insertWriterTableRow(next,'t',0,'below').elements;
    const inserted=next[0].tableData!.rows[1];
    expect(inserted.id).not.toBe(removed.id);
    expect(inserted.cells.every(c=>!removed.cells.some(old=>old.id===c.id))).toBe(true);
    next=insertWriterTableColumn(next,'t',0,'right').elements;
    const oldCol=next[0].tableData!.columns[1].id;
    next=deleteWriterTableColumn(next,'t',1).elements;
    next=insertWriterTableColumn(next,'t',0,'right').elements;
    expect(next[0].tableData!.columns[1].id).not.toBe(oldCol);
    check(next[0].tableData!);
  });
  it('retains nonempty legacy follower text when rebuilding a valid merged range',()=>{
    const e=fixture(), d=e.tableData!;
    d.rows[0].cells[0].colSpan=2;
    d.rows[0].cells[1].mergedInto={rowIndex:0,columnIndex:0};
    const result=insertWriterTableRow([e],'t',1,'below');
    expect(result.changed).toBe(true);
    const out=result.elements[0].tableData!;
    expect(out.rows[0].cells[0].text).toBe('A1\nB1');
    expect(out.rows[0].cells[1].text).toBe('');
    check(out);
  });
  it('recovers conflicting spans without discarding independent text or extra cells',()=>{
    const e=fixture();const d=e.tableData!;
    d.rows[0].cells[0].rowSpan=2;d.rows[0].cells[0].colSpan=2; // no follower references, other cells have their own content
    d.rows[2].cells.push({id:'extra',text:'Surplus'});
    const normalized=normalizeWriterTableData(d)!;expect(normalized.columns.length).toBe(4);
    const next=insertWriterTableRow([e],'t',1,'below');expect(next.changed).toBe(true);
    const output=next.elements[0].tableData!;check(output);
    const texts=output.rows.flatMap(r=>r.cells.map(c=>c.text)).filter(Boolean);
    expect(texts.sort()).toEqual(['A1','A2','A3','B1','B2','B3','C1','C2','C3','Surplus']);
  });
});
