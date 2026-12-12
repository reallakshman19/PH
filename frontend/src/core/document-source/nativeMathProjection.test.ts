import {describe,it,expect} from 'vitest';
import {createNativeMathProjector} from './nativeMathProjection';
import type {OcrAnyBlock,OcrPageResult,OcrWord,NativeOcrTextRun} from '../ocr/types';
type Entry=[string,number,number,number,number];
function fixture(entries:Entry[]=[['x',100,600,7,12],['k',107.4,597.5,3.4,7.2],['=',112,600,8,12],['1',121,600,6,12],['(1)',135,600,10,9]],text='x k=1 (1)',runs:NativeOcrTextRun[]=[{text:'x ',fontSizePt:12,italic:true},{text:'k',fontSizePt:7.2,italic:true},{text:'=',fontSizePt:12,fontFamily:'OpenSymbol'},{text:'1 ',fontSizePt:12},{text:'(1)',fontSizePt:9}]){
 const words:OcrWord[]=entries.map(([text,x,y,width,height],i)=>({id:'w'+i,pageIndex:0,text,normalizedText:text,confidence:1,bbox:{x,y,width,height},source:'native-pdf',lineId:'l',blockId:'b'}));
 const rect={x:100,y:597,width:45,height:16};
 const block:OcrAnyBlock={id:'b',type:'paragraph',text,source:'native-pdf',rect,lineIds:['l'],wordIds:words.map(w=>w.id),nativeTextRuns:runs};
 const page:OcrPageResult={pageIndex:0,pageNumber:1,status:'success',geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,842],blocks:[block],words,
  lines:[{id:'l',pageIndex:0,text,confidence:1,bbox:rect,wordIds:block.wordIds!,blockId:'b',source:'native-pdf',nativeBaseline:{origin:[100,600],axis:[1,0]}}]};
 return {page,block,words};
}
const project=({page,block}:ReturnType<typeof fixture>)=>createNativeMathProjector(page)(block);
describe('native math source evidence',()=>{
 it('CF1 retains numbered equation label outside the native math span',()=>{const f=fixture(),r=project(f)!;expect(r.text).toBe(f.block.text);expect(r.text.slice(r.spans[0].start,r.spans[0].end)).toBe('x k=1');});
 it('CF2 measured lowered baseline becomes native subscript',()=>expect(project(fixture())?.spans[0].atoms).toEqual([{type:'sub',base:'x ',script:'k'},{type:'text',text:'=1'}]));
 it('CF3 measured raised baseline becomes native superscript',()=>{const f=fixture();f.words[1].bbox.y=605;expect(project(f)?.spans[0].atoms[0]).toEqual({type:'super',base:'x ',script:'k'});});
 it('CF4 smaller font without a baseline shift does not invent a script',()=>{const f=fixture();f.words[1].bbox.y=600;expect(project(f)).toBeUndefined();});
 it('CF5 competing source claims and stale readings remain ordinary text',()=>{
  const a=fixture();a.page.blocks.push({...a.block,id:'other'});expect(project(a)).toBeUndefined();
  const b=fixture();b.words[1].text='j';expect(project(b)).toBeUndefined();
  const c=fixture();c.page.blocks.push({id:'part',type:'paragraph',source:'native-pdf',rect:{x:112,y:590,width:5,height:9},text:'2',lineIds:['other']});expect(project(c)).toBeUndefined();
 });
 it('GF1 ordinary prose, raster text and missing transforms are not promoted',()=>{
  const a=fixture();a.block.source='raster';expect(project(a)).toBeUndefined();
  const b=fixture();b.page.viewportTransform=undefined;expect(project(b)).toBeUndefined();
  const c=fixture([['Test pressure = 20',100,600,100,12]],'Test pressure = 20',[{text:'Test pressure = 20',fontSizePt:12}]);expect(project(c)).toBeUndefined();
 });
 it('GF2 source records are unchanged by repeated projection',()=>{const f=fixture(),before=JSON.stringify(f);expect(project(f)).toEqual(project(f));expect(JSON.stringify(f)).toBe(before);});
});
