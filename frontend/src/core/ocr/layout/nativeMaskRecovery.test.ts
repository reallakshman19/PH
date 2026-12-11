import {describe,it,expect} from 'vitest';
import {requiresUnmaskedNativeRecovery,markUnmaskedNativeRecovery} from './nativeRegionVisibility';
import type {OcrPageResult,OcrWord} from '../types';
const word:OcrWord={id:'hidden',pageIndex:0,text:'12.50',normalizedText:'12.50',confidence:1,bbox:{x:10,y:20,width:30,height:10}};
const before:OcrPageResult={pageIndex:0,pageNumber:1,pageType:'mixed',status:'success',blocks:[],words:[word],sourceImageRegions:[{x:100,y:100,width:50,height:50}]};
const after:OcrPageResult={...before,words:[],diagnostics:[{level:'warning',code:'OCR_NATIVE_RENDER_DISAGREEMENT',message:'Stored reading not visible'},{level:'info',code:'OCR_MIXED_IMAGE_REGIONS',message:'Image regions'}]};
describe('native recovery raster authority',()=>{
 it('requires whole page pixels for suppressed runs outside the existing image footprint',()=>{
  expect(requiresUnmaskedNativeRecovery(before,after)).toBe(true);
  const output=markUnmaskedNativeRecovery(after);
  expect(output.diagnostics?.map(d=>d.code)).toEqual(['OCR_NATIVE_RENDER_DISAGREEMENT','OCR_MIXED_FULL_PAGE_FALLBACK']);
  expect(output.sourceImageRegions).toEqual(before.sourceImageRegions);
 });
 it('retains a verified mask if suppressed words lie inside the image footprint',()=>{
  expect(requiresUnmaskedNativeRecovery({...before,sourceImageRegions:[{x:0,y:0,width:100,height:100}]},after)).toBe(false);
  expect(requiresUnmaskedNativeRecovery(before,{...after,words:[word]})).toBe(false);
 });
});
