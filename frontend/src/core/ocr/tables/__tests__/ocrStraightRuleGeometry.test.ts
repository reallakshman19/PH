import { describe,expect,it } from 'vitest';
import { ruledTableFromGeometry } from '../../nativeTableFromGeometry';
import { guidedRegionTableToWriter } from '../../guidedRegionTableToWriter';
import { createOcrRegion } from '../../ocrRegionModel';
import type { OcrWord } from '../../types';
import { detectRuledTableGrid } from '../../verified-table/verifiedTableGeometry';
import { sampleVerifiedTableGray } from '../../verified-table/verifiedTableSampling';
import { findStraightRuleLines } from '../ocrStraightRuleGeometry';

const width=4754,height=420;
const x=[24,214,610,915,1248,1540,1830,2194,2574,2924,3334,3734,4114,4434,4728];
const y=[8,45,88,130,176,222,268,314,360,412];
const rect={x:0,y:0,width,height};
const transform=[1,0,0,-1,0,height] as const;
function lineList(missingOuterRule=false) {
  const pixels=new Uint8Array(width*height).fill(255);
  for(const edge of y){
    if(missingOuterRule&&edge===y[0])continue;
    // The first half of the heading owns two logical rows; only the
    // second half has an inner horizontal boundary at y[2].
    const start=edge===y[2]?x[7]:x[0];
    for(let row=edge;row<edge+4;row++)pixels.fill(0,row*width+start,row*width+x.at(-1)!+4);
  }
  for(const [col,edge] of x.entries()){
    // Full-width title above both halves of the tiered headings. The
    // right-hand columns begin on the last heading tier.
    const start=col===0||col===x.length-1?y[0]:col===7?y[1]:y[3];
    for(let p=start;p<=y.at(-1)!+3;p++)pixels.fill(0,p*width+edge,p*width+edge+4);
  }
  const word=(text:string,col:number,row:number):OcrWord=>({
    bbox:{x:x[col]+20,y:height-y[row]-25,width:80,height:12},
    id:`r${row}-c${col}`,text,normalizedText:text,confidence:.91,pageIndex:0,
  });
  const words=[word('LINE LIST',0,0),word('IDENTIFIERS',0,1),word('DESIGN CONDITIONS',7,1),word('PRESSURE AND TEMPERATURE',7,2)];
  for(let r=3;r<y.length-1;r++)for(let c=0;c<x.length-1;c++)words.push(word(c===2?`00${r}`:`R${r}C${c}`,c,r));
  return {pixels,words};
}
function draft(pixels:Uint8Array,words:OcrWord[]){
  return ruledTableFromGeometry({ region:rect, transform, lines:findStraightRuleLines({ pixels, width, height }),
    words, tolerance:1.6, source:'ocr-straight-rules', pageIndex:0 });
}
describe('wide straight ruled table recovery',()=>{
  it('keeps exact data and two-tier merged headings when the curved reader cannot detect the grid',()=>{
    const {pixels,words}=lineList();
    const h=Math.round(height*850/width);
    expect(detectRuledTableGrid(sampleVerifiedTableGray(pixels,width,height,850,h),850,h)).toBeUndefined();
    const block=draft(pixels,words)!;
    expect(block).toMatchObject({source:'ocr-straight-rules',verificationStatus:'draft'});
    expect(block.rows).toHaveLength(9);
    expect(block.rows[0].cells[0]).toMatchObject({text:'LINE LIST',colSpan:14});
    expect(block.rows[1].cells[0]).toMatchObject({text:'IDENTIFIERS',colSpan:7,rowSpan:2});
    expect(block.rows[1].cells[1]).toMatchObject({text:'DESIGN CONDITIONS',colSpan:7});
    expect(block.rows[2].cells[0]).toMatchObject({text:'PRESSURE AND TEMPERATURE',colSpan:7});
    expect(block.rows.flatMap(r=>r.cells.map(c=>c.text)).filter(Boolean)).toEqual(words.map(w=>w.text));
    expect(block.wordIds).toEqual(words.map(w=>w.id));
    const region=createOcrRegion({id:'wide-table',documentFingerprint:'doc',pageIndex:0,mode:'table',bbox:rect});
    const {element}=guidedRegionTableToWriter(region,{kind:'table',table:null,recoveredTable:block,
      nativeByCell:new Map(),nativeWords:[],fallbackWords:words,sourceImage:new Uint8Array(),width,height});
    expect(element.tableData?.columns).toHaveLength(14);
    expect(element.tableData?.rows[1].cells[0]).toMatchObject({colSpan:7,rowSpan:2});
    expect(element.tableData?.rows[3].cells[2].text).toBe('003');
  });
  it('does not promote an unframed table or discard detached text to manufacture a success',()=>{
    const unframed=lineList(true);
    expect(draft(unframed.pixels,unframed.words)).toBeUndefined();
    const {pixels,words}=lineList();
    const outside={...words[0],id:'outside',bbox:{x:1,y:height-25,width:4,height:12}};
    expect(draft(pixels,[outside,...words])).toBeUndefined();
    expect(draft(new Uint8Array(width*height).fill(255),words)).toBeUndefined();
  });
});
