import type {PortableExportBlock,PortableTableBlock} from './types';
export interface SourceTableContinuation {previous:string;next:string;caption:string}
const sameWidths=(a:PortableTableBlock,b:PortableTableBlock)=>!!a.columnWidths?.length&&!!b.columnWidths?.length&&JSON.stringify(a.columnWidths.map(n=>Math.round(n*20)))===JSON.stringify(b.columnWidths.map(n=>Math.round(n*20)));
/** Export-only opt-in. The physical table fragments, repeated source rows
 * and continuation captions remain untouched in OCR/Writer. In reflowed
 * Word, preserve each source caption as a full-width editable row and each
 * original header as a physical row. Word repeats only the first header.
 * No join through unrelated content, gaps, uncertain cells or layout changes. */
export function reflowContinuedSourceTables(blocks:readonly PortableExportBlock[],pairs:readonly SourceTableContinuation[],captionsOutside=false){
 const byPrevious=new Map(pairs.map(p=>[p.previous,p]));
 const output:PortableExportBlock[]=[];let joined=0;
 for(let i=0;i<blocks.length;i++){
  const block=blocks[i];
  if(block.type!=='table'||!block.elementId){output.push(block);continue;}
  let table=block,last=block.elementId,lastPage=block.pageIndex;
  const captions:PortableExportBlock[]=[];
  while(true){
   const pair=byPrevious.get(last),br=blocks[i+1],caption=blocks[i+2],next=blocks[i+3];
   if(!pair||br?.type!=='pageBreak'||br.fromPageIndex!==lastPage||br.toPageIndex!==br.fromPageIndex+1||
      caption?.type!=='paragraph'||caption.elementId!==pair.caption||
      next?.type!=='table'||next.elementId!==pair.next||next.pageIndex!==br.toPageIndex||
      !table.rows[0]?.repeatHeader||!next.rows[0]?.repeatHeader||!sameWidths(table,next))break;
   const widths=table.columnWidths!;
   const marker:PortableTableBlock['rows'][number]={cantSplit:true,keepWithNext:true,cells:[{
    colSpan:widths.length,width:widths.reduce((a,b)=>a+b,0),children:[caption],
   }]};
   // docx serializes a false header value as an explicit w:tblHeader element.
   // A physical continuation header is an ordinary row, not another Word header.
   const continuationRows=next.rows.map((row,index)=>{
    if(index!==0)return row;
    const {repeatHeader:omitted,...body}=row;void omitted;
    return body;
   });
   if(captionsOutside)captions.push(caption);
   table={...table,rows:[...table.rows,...(captionsOutside?[]:[marker]),...continuationRows]};
   joined++;i+=3;last=next.elementId;lastPage=next.pageIndex;
  }
  output.push(...captions,table);
 }
 return {blocks:output,joined};
}
