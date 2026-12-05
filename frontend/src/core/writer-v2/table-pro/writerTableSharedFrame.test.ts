import { describe, expect, it } from 'vitest';
import { fitFrameTracks } from '../../../../packages/table-pro/src/fixed-frame.js';
import { buildWriterTableVisualModel, writerTableCellStyleToCss } from './writerTableVisualStyles';
import { computeWriterTableGridLayout, hitTestWriterTableCell } from './writerTableGeometry';
import type { WriterElementV2 } from '../types';

function fixture(): WriterElementV2 {
  return { id:'t', type:'tableBox', documentFingerprint:'d', pageIndex:0,
    rect:{x:20,y:40,width:180,height:100}, style:{zIndex:0,fontSize:10},
    createdAt:'2026-12-04',updatedAt:'2026-12-04',hidden:false,locked:false,
    tableData:{hasHeaderRow:true,columns:[{id:'a',label:'A',width:130},{id:'b',label:'B',width:50}],
      rows:[{id:'r1',height:20,cells:[{id:'a1',text:'Merged',rowSpan:2},{id:'b1',text:'B1'}]},
        {id:'r2',height:56,cells:[{id:'a2',text:'',mergedInto:{rowIndex:0,columnIndex:0}},{id:'b2',text:'B2'}]}]} };
}
describe('shared fixed-frame table layout', () => {
  it('fits extreme and missing weights inside the authored rectangle', () => {
    for (const weights of [[1,1000,1],[undefined,100,2],[1e308,1e308,1],[0,NaN,-2]]) {
      for (const total of [9,100,300]) {
        const tracks=fitFrameTracks(weights,total,16);
        expect(tracks.every(n=>Number.isFinite(n)&&n>=0)).toBe(true);
        expect(tracks.reduce((a,b)=>a+b,0)).toBeCloseTo(total,8);
      }
    }
    expect(fitFrameTracks([1,1000,1],100,16)).toEqual([16,68,16]);
  });
  it('matches rendering and hit-testing exactly at different zooms', () => {
    const e=fixture(), original=JSON.stringify(e);
    const base=buildWriterTableVisualModel({element:e,width:180,height:100})!;
    for(const scale of [.25,1,2,4]){
      const width=180*scale,height=100*scale;
      const visual=buildWriterTableVisualModel({element:e,width,height})!;
      const grid=computeWriterTableGridLayout({element:e,rect:{x:0,y:0,width,height}})!;
      expect(visual.headerHeight).toBeCloseTo(base.headerHeight*scale);
      expect(grid.columnWidths).toEqual(visual.columnWidths);
      expect(grid.rowHeights).toEqual(visual.bodyRowHeights);
      for(const [i,cell] of visual.bodyCells.entries()){
        expect(cell.width).toBeCloseTo(base.bodyCells[i].width*scale);
        expect(cell.height).toBeCloseTo(base.bodyCells[i].height*scale);
        const g=grid.cells[i].rect;
        expect(g.y).toBeCloseTo(height-cell.y-cell.height);
        expect(hitTestWriterTableCell(grid,{x:g.x+g.width/2,y:g.y+g.height/2})).toEqual({elementId:'',rowIndex:cell.rowIndex,columnIndex:cell.columnIndex});
      }
    }
    expect(JSON.stringify(e)).toBe(original);
  });
  it('keeps narrow tables inside the original box rather than spilling into the PDF', () => {
    const e=fixture();
    e.rect={x:20,y:40,width:10,height:10};
    const model=buildWriterTableVisualModel({element:e,width:10,height:10})!;
    expect(model.columnWidths.reduce((a,b)=>a+b,0)).toBeCloseTo(10);
    expect(model.headerHeight+model.bodyRowHeights.reduce((a,b)=>a+b,0)).toBeCloseTo(10);
    for(const cell of [...model.headerCells,...model.bodyCells]){
      expect(cell.x+cell.width).toBeLessThanOrEqual(10.00001);
      expect(cell.y+cell.height).toBeLessThanOrEqual(10.00001);
    }
  });
  it('scales visual font and padding without mutating persisted style', () => {
    const style={fontSize:10,padding:4,borders:{top:{width:1,style:'single' as const}}};
    const css=writerTableCellStyleToCss(style,2);
    expect(css.fontSize).toBe(20);
    expect(css.padding).toBe('8px');
    expect(css.borderTop).toBe('2px solid #CBD5E1');
    expect(style.fontSize).toBe(10);
  });
});
