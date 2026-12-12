import {describe,it,expect} from 'vitest';
import {createRasterProseTableConflict} from './rasterProseOwnership';
import {captureRasterWordEvidence} from '../engines/rasterSymbolEvidence';
import type {OcrBlock,OcrLine,OcrWord,OcrTableBlock} from '../types';

function fixture(){
 const words:OcrWord[]=[],lines:OcrLine[]=[],blocks:OcrBlock[]=[];
 const viewportTransform=[1,0,0,-1,0,842] as const;
 for(const [lane,x] of [48,308].entries())for(let i=0;i<3;i++){
  const id='p'+lane+i,top=90+i*150,reading=['A measured drawing provides the geometry','needed to understand the original assembly','and its connection to other components.'];
  const wordIds:string[]=[],lineIds:string[]=[];
  for(const [j,text] of reading.entries()){
   const lineId=id+'l'+j,y=top+j*13,rect={x,y:842-y-11,width:222,height:11},wordId=lineId+'w';
   const rasterEvidence=captureRasterWordEvidence(text,[{text,bbox:{x0:x,y0:y,x1:x+222,y1:y+11}}],viewportTransform);
   words.push({id:wordId,pageIndex:0,text,normalizedText:text.toLowerCase(),confidence:.9,bbox:rect,lineId,blockId:id,rasterEvidence});
   lines.push({id:lineId,pageIndex:0,text,bbox:rect,confidence:.9,wordIds:[wordId],blockId:id});wordIds.push(wordId);lineIds.push(lineId);
  }
  blocks.push({id,type:'paragraph',text:reading.join(' '),rect:{x,y:842-top-37,width:222,height:37},wordIds,lineIds});
 }
 const rows=[0,1,2].map(j=>({id:'r'+j,cells:[blocks[0],blocks[3]].map((b,i)=>{const w=words.find(w=>w.id===b.wordIds![j])!;return {id:'c'+j+i,bbox:w.bbox,wordIds:[w.id],text:w.text,confidence:.9};})}));
 const table:OcrTableBlock={id:'t',type:'table',rect:{x:48,y:715,width:482,height:37},wordIds:rows.flatMap(r=>r.cells.flatMap(c=>c.wordIds)),rows};
 return {pageIndex:0,width:595,height:842,viewportTransform,words,lines,blocks,table};
}
describe('raster independent wrapped prose ownership',()=>{
 it('CF1 independent complete opposite-lane paragraphs cannot become a whitespace table',()=>{const f=fixture();expect(createRasterProseTableConflict(f)(f.table)).toBe(true);});
 it('CF2 partial claims do not erase a local table candidate',()=>{const f=fixture();f.table.wordIds=f.table.wordIds?.slice(1);expect(createRasterProseTableConflict(f)(f.table)).toBe(false);});
 it('CF3 crossing row ownership remains ambiguous',()=>{const f=fixture();const r=f.table.rows[0];r.cells.reverse();expect(createRasterProseTableConflict(f)(f.table)).toBe(false);});
 it('CF4 missing raster line ownership or transform cannot authorize reclassification',()=>{const f=fixture();f.lines[0].blockId='foreign';expect(createRasterProseTableConflict(f)(f.table)).toBe(false);const g=fixture();expect(createRasterProseTableConflict({...g,viewportTransform:undefined})(g.table)).toBe(false);});
 it('CF5 repeated compact labels do not establish independent wrapped prose',()=>{const f=fixture();f.lines[1].text='Compact heading';expect(createRasterProseTableConflict(f)(f.table)).toBe(false);});
 it('GF1 source records and table candidate remain immutable',()=>{const f=fixture(),before=JSON.stringify(f);createRasterProseTableConflict(f)(f.table);expect(JSON.stringify(f)).toBe(before);});
 it('GF2 single-lane table candidates are not reclassified',()=>{const f=fixture();f.table.wordIds=f.blocks[0].wordIds;expect(createRasterProseTableConflict(f)(f.table)).toBe(false);});
});
