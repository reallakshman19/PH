import {describe,it,expect} from 'vitest';
import {createRasterMathProjector} from './rasterMathProjection';
import {captureRasterWordEvidence} from '../engines/rasterSymbolEvidence';
import type {OcrPageResult,OcrWord} from '../types';
function fixture(text='F = ma'){
 const transform=[1,0,0,-1,0,200] as const;
 let x=20;
 const words:OcrWord[]=text.split(' ').map((value,i)=>{
  const nodes=[...value].map(ch=>{const a=x;x+=10;return {text:ch,bbox:{x0:a,y0:30,x1:a+9,y1:42},confidence:90};});x+=5;
  return {id:'w'+i,pageIndex:0,lineId:'l',text:value,normalizedText:value,bbox:{x:nodes[0].bbox.x0,y:158,width:nodes.at(-1)!.bbox.x1-nodes[0].bbox.x0,height:12},confidence:.9,rasterEvidence:captureRasterWordEvidence(value,nodes,transform)};
 });
 const box={x:20,y:158,width:x-20,height:12},ids=words.map(w=>w.id);
 const page:OcrPageResult={pageIndex:0,pageNumber:1,status:'success',geometryProvenance:'pdf-user-space-v2',viewportTransform:transform,width:200,height:200,words,
 lines:[{id:'l',pageIndex:0,text,bbox:box,confidence:.9,wordIds:ids}],
 blocks:[{id:'e',type:'equation',source:'ocr-equation-candidate',text,rect:box,wordIds:ids,lineIds:['l'],latex:'not authoritative',verificationStatus:'draft'}]};
 return page;
}
describe('raster literal math projection',()=>{
 const project=(p:OcrPageResult)=>createRasterMathProjector(p)(p.blocks[0]);
 it('CF1 complete witnessed literal uses editable native math, not draft LaTeX',()=>{const p=fixture();expect(project(p)).toEqual({text:'F = ma',spans:[{start:0,end:6,atoms:[{type:'text',text:'F = ma'}]}]});});
 it('CF2 numbered display retains label outside native math',()=>{const p=fixture('F = ma (2)');expect(project(p)?.spans[0].end).toBe(6);});
 it('CF3 duplicate claims or stale symbol reading remain editable text',()=>{const p=fixture();p.blocks.push({...p.blocks[0],id:'duplicate'});expect(project(p)).toBeUndefined();const q=fixture();q.words![0].text='G';expect(project(q)).toBeUndefined();});
 it('CF4 engineering assignment and malformed expression are not promoted',()=>{expect(project(fixture('PS = 123'))).toBeUndefined();expect(project(fixture('F = (ma'))).toBeUndefined();});
 it('CF5 verified user math and split fraction stay on their established paths',()=>{const p=fixture();p.blocks[0].latexVerified=true;expect(project(p)).toBeUndefined();const q=fixture();q.blocks[0].lineIds=['l','other'];expect(project(q)).toBeUndefined();});
 it('GF1 original readings and candidate unchanged',()=>{const p=fixture(),before=JSON.stringify(p);project(p);expect(JSON.stringify(p)).toBe(before);});
 it('GF2 native source and missing physical geometry unchanged',()=>{const p=fixture();p.words![0].source='native-pdf';expect(project(p)).toBeUndefined();const q=fixture();delete q.geometryProvenance;expect(project(q)).toBeUndefined();});
});
