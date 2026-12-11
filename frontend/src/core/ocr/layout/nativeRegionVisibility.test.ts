import {describe,it,expect} from 'vitest';
import {reconcileNativeRegionPaint,recoverEmptyNativeReading,requiresUnmaskedNativeRecovery} from './nativeRegionVisibility';
import type {OcrPageResult,OcrWord,OcrTableBlock} from '../types';
const words:OcrWord[]=['hidden','visible'].map((id,i)=>({id,pageIndex:0,text:id,normalizedText:id,confidence:1,source:'native-pdf',bbox:{x:i*30,y:10,width:20,height:10},lineId:id}));
const table:OcrTableBlock={id:'grid',type:'table',rect:{x:0,y:0,width:60,height:25},wordIds:words.map(w=>w.id),lineIds:words.map(w=>w.id),
 rows:[{id:'row',cells:words.map(w=>({id:w.id+'-cell',sourceRunIds:[w.id],text:w.text,confidence:1,bbox:w.bbox}))}]};
const page:OcrPageResult={pageIndex:0,pageNumber:1,status:'success',pageType:'bornDigital',geometryProvenance:'pdf-user-space-v2',words,
 lines:words.map(w=>({id:w.id,pageIndex:0,text:w.text,wordIds:[w.id],bbox:w.bbox,confidence:1})),blocks:[table]};
describe('visible native source recovery',()=>{
 it('keeps a completely empty visible grid editable and routes its raster to the existing mixed OCR path',()=>{
  const after=reconcileNativeRegionPaint(page,()=> 'uniform');
  expect(after.words).toEqual([]);expect(after.lines).toEqual([]);
  expect(after.blocks[0]).toMatchObject({id:'grid',lineIds:[],rows:[{cells:[{text:''},{text:''}]}]});
  expect(recoverEmptyNativeReading(page,after).pageType).toBe('mixed');
 });
 it('preserves a visible cell and still recovers potentially missing raster readings',()=>{
  const after=reconcileNativeRegionPaint(page,r=>r.x===0?'uniform':'nonuniform');
  expect(after.blocks[0]).toMatchObject({lineIds:['visible'],wordIds:['visible'],rows:[{cells:[{text:''},{text:'visible'}]}]});
  expect(recoverEmptyNativeReading(page,after).pageType).toBe('mixed');
  expect(recoverEmptyNativeReading(page,page)).toBe(page);
 });
 it('retains partial cell content with localized warning rather than inventing the remaining glyphs',()=>{
  const combined:OcrTableBlock={...table,rows:[{id:'row',cells:[{id:'both',text:'hidden visible',sourceRunIds:['hidden','visible'],confidence:1,bbox:table.rect}]}]};
  const after=reconcileNativeRegionPaint({...page,blocks:[combined]},r=>r.x===0?'uniform':'nonuniform');
  expect(after.blocks[0]).toEqual(combined);
  expect(after.diagnostics?.some(d=>d.targetId==='both')).toBe(true);
  expect(recoverEmptyNativeReading(page,after).pageType).toBe('mixed');
 });
});

it('does not equate textured pixels with a visible reading when PDF explicitly contains non-painting text',()=>{
 const source:OcrPageResult={...page,diagnostics:[{level:'warning',code:'TABLE_EXTRACTION_PARTIAL',targetId:'native-paint-nonpainting-0',message:'Non-painting operators'}]};
 const unchanged=reconcileNativeRegionPaint(source,()=> 'nonuniform');
 expect(unchanged).toBe(source);
 const recovered=recoverEmptyNativeReading(source,unchanged);
 expect(recovered.pageType).toBe('mixed');expect(requiresUnmaskedNativeRecovery(source,recovered)).toBe(true);
 expect(recovered.words).toEqual(page.words);
});
