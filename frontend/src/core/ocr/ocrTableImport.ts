import { measuredBorderlessRowPitch } from './ocrMeasuredRowPitch';
import { recoverMeasuredRowHeights } from './ocrTableRowHeights';
import { corroboratedColumnEdges, nearestColumnEdge } from './ocrTableColumnConsensus';
import { projectRectWithAffineTransform } from './ocrViewportGeometry';
import type { PdfRect, WriterTableData, WriterTableCellStyle } from '../writer-v2/types';
import type { OcrTableBlock, OcrTableCell, OcrAffineTransform } from './types';
import { fromIndexedTable, type IndexedCell } from '../../../packages/table-pro/src/reconstruction.js';
import { runsFor } from '../../../packages/table-pro/src/content.js';
import { occupancy } from '../../../packages/table-pro/src/core.js';

export interface OcrTableImportResult {
  data: WriterTableData;
  sources: Map<string,OcrTableCell>;
  headerSources: Map<string,OcrTableCell>;
  warnings: string[];
}
const MAX_CELLS=100000;
const span=(value:number|undefined,limit:number)=>Math.max(1,Math.min(limit,Number.isSafeInteger(value)?value!:1));
const key=(r:number,c:number)=>r+':'+c;
const finiteRect=(r:PdfRect|undefined):r is PdfRect=>!!r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;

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
    box:finiteRect(cell.bbox)?(options.viewportTransform?projectRectWithAffineTransform(cell.bbox,options.viewportTransform):cell.bbox):undefined})));
  const boxes=physical.map(p=>p.box);
  let edges:number[]=[],tol=0;
  if(boxes.some(finiteRect)){
    const valid=boxes.filter(finiteRect);
    const typical=valid.map(b=>b.width).sort((a,b)=>a-b)[Math.floor(valid.length/2)];
    tol=Math.max(.05,Math.min(2,typical*.035));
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
  const nearest=(v:number)=>nearestColumnEdge(edges,v);
  let placed:Placed[]=[];
  let unresolved:typeof physical=[];
  // Use edges only if every cell's span agrees and every physical cell has a
  // distinct owner. No geometric invention of extra merged cells.
  let geometric=edges.length>1&&(edges.length-1)*nr<=MAX_CELLS;
  if(geometric){
    for(const item of physical){
      if(!item.box)continue;
      const b=item.box,col=nearest(b.x),end=nearest(b.x+b.width);
      const rs=span(item.cell.rowSpan,nr-item.r),cs=span(item.cell.colSpan,MAX_CELLS);
      if(end-col!==cs||Math.abs(edges[col]-b.x)>tol||Math.abs(edges[end]-b.x-b.width)>tol||!fits(item.r,col,rs,cs)){geometric=false;break;}
      const p={item,col,rs,cs};mark(p);placed.push(p);
    }
  }
  if(!geometric&&tol>0){
    // A single conflicting measurement must not invalidate a grid independently
    // corroborated by complete rows. Do not infer ownership for rejected boxes.
    const consensus=corroboratedColumnEdges(physical.flatMap(item=>item.box?[{row:item.r,x:item.box.x,width:item.box.width,span:span(item.cell.colSpan,MAX_CELLS)}]:[]),tol);
    if(consensus&&(consensus.length-1)*nr<=MAX_CELLS){
      edges=consensus;used.clear();placed=[];unresolved=[];geometric=true;
      const candidates:Placed[]=[];
      for(const item of physical){
        if(!item.box)continue;
        const b=item.box,col=nearest(b.x),end=nearest(b.x+b.width);
        const rs=span(item.cell.rowSpan,nr-item.r),cs=span(item.cell.colSpan,MAX_CELLS);
        if(end-col!==cs||Math.abs(edges[col]-b.x)>tol||Math.abs(edges[end]-b.x-b.width)>tol){unresolved.push(item);continue;}
        candidates.push({item,col,rs,cs});
      }
      const owners=new Map<string,Placed>();
      const conflicts=new Set<Placed>();
      for(const p of candidates)for(let y=p.item.r;y<p.item.r+p.rs;y++)for(let x=p.col;x<p.col+p.cs;x++){
        const k=key(y,x),prior=owners.get(k);
        if(prior){conflicts.add(prior);conflicts.add(p);}else owners.set(k,p);
      }
      for(const p of candidates){
        if(conflicts.has(p)){unresolved.push(p.item);continue;}
        mark(p);placed.push(p);
      }
      warnings.push('Conflicting cell geometry: retained corroborated column anchors; unresolvable readings remain editable.');
    }
  }
  if(geometric){
    // Reserve every located cell first. A missing box may occupy a slot only
    // when source order, measured neighbors and explicit span leave one choice.
    // Never shift measured cells merely to accommodate an unlocated reading.
    const anchors=new Map(placed.map(p=>[p.item,p]));
    let rowStart=0;
    for(let i=0;i<physical.length;i++){
      const item=physical[i];
      if(i===0||physical[i-1].r!==item.r)rowStart=i;
      if(item.box)continue;
      const rs=span(item.cell.rowSpan,nr-item.r),cs=span(item.cell.colSpan,edges.length-1);
      let lo=0,hi=edges.length-1;
      for(let j=i-1;j>=rowStart;j--){
        const prior=anchors.get(physical[j]);
        if(prior){lo=prior.col+prior.cs;break;}
      }
      for(let j=i+1;j<physical.length&&physical[j].r===item.r;j++){
        const next=anchors.get(physical[j]);
        if(next){hi=next.col;break;}
      }
      const candidates:number[]=[];
      for(let c=lo;c+cs<=hi;c++){
        if(fits(item.r,c,rs,cs))candidates.push(c);
        if(candidates.length>1)break;
      }
      // Two consecutive unlocated readings cannot resolve their ownership by
      // iterating in arbitrary order; keep them separately for review.
      const adjacentMissing=(i>rowStart&&!physical[i-1].box)||(i+1<physical.length&&physical[i+1].r===item.r&&!physical[i+1].box);
      if(candidates.length===1&&!adjacentMissing){
        const p={item,col:candidates[0],rs,cs};mark(p);placed.push(p);anchors.set(item,p);
      }else unresolved.push(item);
    }
    if(unresolved.length)warnings.push(unresolved.length+' cell reading(s) have ambiguous column ownership; retained in editable recovery rows.');
  }
  if(!geometric){
    used.clear();placed=[];edges=[];unresolved=[];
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
  const nc=placed.reduce((n,p)=>Math.max(n,p.col+p.cs),geometric?edges.length-1:1);
  const sums=new Float64Array(nc),counts=new Uint32Array(nc),rowHeights=new Float64Array(nr);
  for(const p of placed)if(p.item.box){
    if(p.cs===1){sums[p.col]+=p.item.box.width;counts[p.col]++;}
    if(p.rs===1)rowHeights[p.item.r]=Math.max(rowHeights[p.item.r],p.item.box.height);
  }
  if((block.source==='native-pdf'?block.id.startsWith('native-borderless-'):block.rowGeometry==='ink-bands')&&geometric&&!unresolved.length&&placed.length===physical.length&&placed.every(p=>p.rs===1&&p.item.box)){
    const bands:PdfRect[][]=Array.from({length:nr},()=>[]);for(const p of placed)bands[p.item.r].push(p.item.box!);
    measuredBorderlessRowPitch(bands,rowHeights);
  }
  recoverMeasuredRowHeights(rowHeights,placed.flatMap(p=>p.rs>1&&p.item.box?[{row:p.item.r,span:p.rs,height:p.item.box.height}]:[]));
  const widths=Array.from({length:nc},(_,c)=>geometric?edges[c+1]-edges[c]:counts[c]?sums[c]/counts[c]:options.fallbackColumnWidth??120);
  const heights=Array.from({length:nr},(_,r)=>rowHeights[r]||24);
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
    return b.r0===0&&b.r1===0&&b.c0===c&&b.c1===c&&assigned.get(id)!==undefined&&!assigned.get(id)?.runs?.length&&!assigned.get(id)?.sourceStyle;
  }).every(Boolean);
  if(options.useFirstRowAsHeader&&!header)warnings.push('Complex or incomplete heading retained as an editable body row.');
  const offset=header?1:0;
  const headerSources=new Map<string,OcrTableCell>();
  if(header)for(let c=0;c<nc;c++)headerSources.set('ocr-col-'+(c+1),assigned.get(grid[0][c]!)!);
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
        const style=source?.sourceStyle??(source&&source.confidence<.7&&(source.text.trim()||source.sourceVisibility==='suppressed')?{backgroundColor:'#FEF3C7'}:undefined);
        const ink=block.source!=='native-pdf'&&(block.rowGeometry==='ink-bands'||block.source==='ocr-straight-rules')&&geometric&&!unresolved.length&&source?.wordIds?.length&&source.text.trim()&&Number.isFinite(source.inferredInkLeft)&&source.inferredInkLeft!>=0&&source.inferredInkLeft!<widths[c]&&b.c0===b.c1&&b.r0===b.r1;
        return {id,text:result.table.cells[owner].text,...(source?.runs?{runs:runsFor(result.table.cells[owner].text,source.runs)}:{}),rowSpan:b.r1>b.r0?b.r1-b.r0+1:undefined,
          colSpan:b.c1>b.c0?b.c1-b.c0+1:undefined,
          style:ink?{...style,sourceAlignment:'left' as const,sourceInsets:{left:source!.inferredInkLeft!,right:0,top:0,bottom:0}}:style};
      })};
    }),
    defaultCellStyle:{...defaultCellStyle,...((block.id.startsWith('paired-rows-')||block.source==='native-pdf'&&block.id.startsWith('native-borderless-'))?{borders:Object.fromEntries(['top','right','bottom','left'].map(side=>[side,{style:'none' as const,width:0}]))}:{} )},headerCellStyle:header?{...headerCellStyle}:undefined,
  };
  for(const item of unresolved){
    const r=data.rows.length, id=unique(item.cell.id,'unlocated-cell-'+r);
    sources.set(id,item.cell);
    data.rows.push({id:unique(undefined,'unlocated-row-'+r),cells:data.columns.map((_,c)=>c===0?{
      id,text:item.cell.text??'',...(item.cell.runs?{runs:runsFor(item.cell.text??'',item.cell.runs)}:{}),style:{backgroundColor:'#FEF3C7'},
    }:{id:unique(undefined,'unlocated-cell-'+r+'-'+c),text:''})});
  }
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
  return {data,sources,headerSources,warnings:[...warnings,...result.warnings]};
}
