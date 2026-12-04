import type { OcrTableBlock } from '../types';
import type { VerifiedTableDraft } from './verifiedTableTypes';

/** Presentation-only rectangular projection of the recognized grid. The
 * original curved source rectangles and recognition receipts stay immutable. */
export function createVerifiedTableOutputGrid(draft:VerifiedTableDraft):OcrTableBlock {
  const count=draft.rows[0]?.length??0;
  const rect={x:0,y:0,width:300,height:Math.max(80,Math.min(240,300*draft.height/Math.max(1,draft.width)))};
  const widths=Array.from({length:count},(_,c)=>draft.rows.reduce((sum,row)=>sum+(row[c]?.sourceRect.width??0),0)||1);
  const heights=draft.rows.map(row=>row.reduce((sum,cell)=>sum+cell.sourceRect.height,0)/Math.max(1,row.length)||1);
  const sumW=widths.reduce((a,b)=>a+b,0),sumH=heights.reduce((a,b)=>a+b,0);
  let y=0;
  const rows=draft.rows.map((row,r)=>{
    const height=heights[r]/sumH*rect.height;let x=0;
    const cells=row.map((cell,c)=>{
      const width=widths[c]/sumW*rect.width;
      const result={id:cell.id,text:cell.text,confidence:cell.status==='candidate'?1:0,bbox:{x,y,width,height}};
      x+=width;return result;
    });
    y+=height;return {id:'output-row-'+r,cells};
  });
  return {id:'verified-output-grid',type:'table',rect,bbox:rect,rows};
}

/** Map only dimensions, never recognized text or source bounding boxes. */
export function applyVerifiedOutputDimensions(data:import('../../writer-v2/types').WriterTableData,grid:OcrTableBlock){
  const widths=grid.rows[0]?.cells.map(c=>c.bbox.width)??[];
  const heights=grid.rows.map(r=>r.cells[0]?.bbox.height??0);
  if(widths.length!==data.columns.length||heights.length!==data.rows.length)return data;
  if([...widths,...heights].some(v=>!Number.isFinite(v)||v<=0))return data;
  const totalW=data.columns.reduce((n,c)=>n+(c.width??120),0);
  const totalH=data.rows.reduce((n,r)=>n+(r.height??24),0);
  const sumW=widths.reduce((a,b)=>a+b,0),sumH=heights.reduce((a,b)=>a+b,0);
  return {...data,columns:data.columns.map((c,i)=>({...c,width:totalW*widths[i]/sumW})),
    rows:data.rows.map((r,i)=>({...r,height:totalH*heights[i]/sumH}))};
}
