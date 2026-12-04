import type { PdfRect, WriterTableData, WriterTableCellStyle } from '../writer-v2/types';
import type { OcrTableBlock, OcrTableCell, OcrAffineTransform } from './types';
import { fromIndexedTable, type IndexedCell } from '../../../packages/table-pro/src/reconstruction.js';
import { occupancy } from '../../../packages/table-pro/src/core.js';

export interface OcrTableImportResult {
  data: WriterTableData;
  sources: Map<string,OcrTableCell>;
  warnings: string[];
}
const MAX_CELLS=100000;
const span=(value:number|undefined,limit:number)=>Math.max(1,Math.min(limit,Number.isSafeInteger(value)?value!:1));
const key=(r:number,c:number)=>r+':'+c;
const finiteRect=(r:PdfRect|undefined):r is PdfRect=>!!r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;

function displayRect(rect:PdfRect, matrix?:OcrAffineTransform):PdfRect {
  if(!matrix)return rect;
  const [a,b,c,d,e,f]=matrix;
  const points=[0,rect.width].flatMap(dx=>[0,rect.height].map(dy=>({
    x:a*(rect.x+dx)+c*(rect.y+dy)+e,y:b*(rect.x+dx)+d*(rect.y+dy)+f,
  })));
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  return {x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)};
}

const defaultCellStyle: WriterTableCellStyle={
  fontFamily:'Aptos',fontSize:10,textColor:'#111827',padding:6,alignment:'left',verticalAlign:'top',
  borders:Object.fromEntries(['top','right','bottom','left'].map(side=>[side,{style:'single',color:'#CBD5E1',width:.5}])),
};
const headerCellStyle:WriterTableCellStyle={bold:true,alignment:'center',verticalAlign:'middle',backgroundColor:'#E2E8F0'};

/** OCR engines return physical cells in reading order, not a padded logical
 * matrix. Prefer coherent bounding-box column edges, otherwise pack physical
 * cells around earlier spans. Both paths feed the same canonical occupancy
 * kernel. Geometry is never used to guess or discard cell text. */
export function importOcrTable(block:OcrTableBlock, options:{
  useFirstRowAsHeader?:boolean; fallbackColumnWidth?:number; viewportTransform?:OcrAffineTransform;
}={}):OcrTableImportResult{
  const rows=block.rows??[],nr=Math.max(1,rows.length),warnings:string[]=[];
  const physical=rows.flatMap((row,r)=>(row.cells??[]).map(cell=>({r,cell,
    box:finiteRect(cell.bbox)?displayRect(cell.bbox,options.viewportTransform):undefined})));
  const boxes=physical.map(p=>p.box);
  let edges:number[]=[];
  if(physical.length&&boxes.every(finiteRect)){
    const valid=boxes.filter(finiteRect);
    const typical=valid.map(b=>b.width).sort((a,b)=>a-b)[Math.floor(valid.length/2)];
    const tol=Math.max(.05,Math.min(2,typical*.035));
    const values=valid.flatMap(b=>[b.x,b.x+b.width]).sort((a,b)=>a-b);
    let group:number[]=[];
    for(const v of values){if(group.length&&v-group[0]>tol){edges.push(group.reduce((a,b)=>a+b,0)/group.length);group=[];}group.push(v);}
    if(group.length)edges.push(group.reduce((a,b)=>a+b,0)/group.length);
  }
  type Placed={item:typeof physical[number];col:number;rs:number;cs:number};
  const used=new Set<string>();
  const fits=(r:number,c:number,rs:number,cs:number)=>{
    if(c<0||(c+cs)*nr>MAX_CELLS)return false;
    for(let y=r;y<r+rs;y++)for(let x=c;x<c+cs;x++)if(used.has(key(y,x)))return false;
    return true;
  };
  const mark=(p:Placed)=>{for(let y=p.item.r;y<p.item.r+p.rs;y++)for(let x=p.col;x<p.col+p.cs;x++)used.add(key(y,x));};
  const nearest=(v:number)=>edges.reduce((best,x,i)=>Math.abs(x-v)<Math.abs(edges[best]-v)?i:best,0);
  let placed:Placed[]=[];
  // Use edges only if every cell's span agrees and every physical cell has a
  // distinct owner. No geometric invention of extra merged cells.
  let geometric=edges.length>1&&(edges.length-1)*nr<=MAX_CELLS;
  if(geometric){
    for(const item of physical){
      const b=item.box!,col=nearest(b.x),end=nearest(b.x+b.width);
      const rs=span(item.cell.rowSpan,nr-item.r),cs=span(item.cell.colSpan,MAX_CELLS);
      if(end-col!==cs||!fits(item.r,col,rs,cs)){geometric=false;break;}
      const p={item,col,rs,cs};mark(p);placed.push(p);
    }
  }
  if(!geometric){
    used.clear();placed=[];edges=[];
    let last=-1,col=0;
    for(const item of physical){
      if(item.r!==last){last=item.r;col=0;}
      const rs=span(item.cell.rowSpan,nr-item.r),cs=span(item.cell.colSpan,Math.max(1,Math.floor(MAX_CELLS/nr)));
      while(!fits(item.r,col,rs,cs)){
        col++;
        if((col+cs)*nr>MAX_CELLS)throw new RangeError('Table exceeds 100,000 logical cells; source OCR remains available.');
      }
      const p={item,col,rs,cs};mark(p);placed.push(p);col+=cs;
    }
    if(physical.some(p=>p.box))warnings.push('Cell geometry was inconsistent; source row order and explicit spans were used.');
  }
  const nc=placed.reduce((n,p)=>Math.max(n,p.col+p.cs),1);
  const widths=Array.from({length:nc},(_,c)=>{
    if(geometric)return edges[c+1]-edges[c];
    const candidates=placed.filter(p=>p.col===c&&p.cs===1&&p.item.box).map(p=>p.item.box!.width);
    return candidates.length?candidates.reduce((n,w)=>n+w,0)/candidates.length:options.fallbackColumnWidth??120;
  });
  const heights=Array.from({length:nr},(_,r)=>{
    const candidates=placed.filter(p=>p.item.r===r&&p.rs===1&&p.item.box).map(p=>p.item.box!.height);
    return candidates.length?Math.max(...candidates):24;
  });
  const cells:IndexedCell[]=placed.map(p=>({row:p.item.r,column:p.col,rowSpan:p.rs,colSpan:p.cs,
    text:p.item.cell.text??'',sourceId:p.item.cell.id,confidence:p.item.cell.confidence}));
  // Text-only OCR table blocks still have a useful editable fallback.
  if(!cells.length&&block.text)cells.push({row:0,column:0,text:block.text});
  const result=fromIndexedTable({rows:nr,columns:nc,cells});
  const {grid,bounds}=occupancy(result.table);
  const assigned=new Map(result.assignments.map(a=>[a.cellId,placed[a.tokenIndex]?.item.cell]));
  const sources=new Map<string,OcrTableCell>(),ids=new Set<string>();
  const unique=(preferred:string|undefined,fallback:string)=>{
    let id=preferred||fallback;while(ids.has(id))id+='-';ids.add(id);return id;
  };
  // Only a complete, unmerged first row can be represented as the existing
  // Writer synthetic header. A complex heading stays a real editable row.
  const header=options.useFirstRowAsHeader===true&&nr>1&&Array.from({length:nc},(_,c)=>{
    const id=grid[0][c]!,b=bounds.get(id)!;
    return b.r0===0&&b.r1===0&&b.c0===c&&b.c1===c&&assigned.get(id)!==undefined;
  }).every(Boolean);
  if(options.useFirstRowAsHeader&&!header)warnings.push('Complex or incomplete heading retained as an editable body row.');
  const offset=header?1:0;
  const data:WriterTableData={
    hasHeaderRow:header,
    columns:Array.from({length:nc},(_,c)=>({
      id:'ocr-col-'+(c+1),label:header?result.table.cells[grid[0][c]!].text:'',width:widths[c],style:{alignment:'left'},
    })),
    rows:result.table.rows.slice(offset).map((_,i)=>{
      const r=i+offset;
      return {id:unique(rows[r]?.id,'ocr-row-'+r),height:heights[r],cells:Array.from({length:nc},(_,c)=>{
        const owner=grid[r][c]!,b=bounds.get(owner)!;
        if(b.r0!==r||b.c0!==c)return {id:unique(undefined,'covered-'+r+'-'+c),text:'',mergedInto:{rowIndex:b.r0-offset,columnIndex:b.c0}};
        const source=assigned.get(owner),id=unique(source?.id,'ocr-cell-'+r+'-'+c);
        if(source)sources.set(id,source);
        return {id,text:result.table.cells[owner].text,rowSpan:b.r1>b.r0?b.r1-b.r0+1:undefined,
          colSpan:b.c1>b.c0?b.c1-b.c0+1:undefined,
          style:source&&source.confidence<.7?{backgroundColor:'#FEF3C7'}:undefined};
      })};
    }),
    defaultCellStyle:{...defaultCellStyle},headerCellStyle:header?{...headerCellStyle}:undefined,
  };
  // The packing path avoids collisions. If the kernel ever returns a
  // displaced source, keep its content in ordinary editable recovery rows.
  for(const recovered of result.table.recovered){
    const source=recovered.payload as IndexedCell;
    if(typeof source?.text!=='string'||!source.text)continue;
    const r=data.rows.length;
    data.rows.push({id:unique(undefined,'recovered-row-'+r),cells:data.columns.map((_,c)=>({
      id:unique(undefined,'recovered-cell-'+r+'-'+c),text:c===0?source.text:'',
    }))});
  }
  return {data,sources,warnings:[...warnings,...result.warnings]};
}
