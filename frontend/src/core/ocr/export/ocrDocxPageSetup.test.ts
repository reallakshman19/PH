import {describe,it,expect} from 'vitest';
import {sourceDocxPageSetup} from './ocrDocxPageSetup';
import type {OcrPageResult,OcrWord} from '../types';
const word:OcrWord={id:'a',text:'−12.50',normalizedText:'−12.50',pageIndex:0,confidence:95,bbox:{x:12,y:770,width:40,height:10}};
const page:OcrPageResult={status:'success',pageIndex:0,pageNumber:1,pageType:'scanned',geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,800],width:600,height:800,words:[word],blocks:[{id:'prose',type:'paragraph',rect:word.bbox,text:word.text,wordIds:['a']}]};
describe('physical raster prose margins',()=>{
 it('CF: measured raster prose reduces source margins without changing physical size',()=>{expect(sourceDocxPageSetup(page)).toMatchObject({width:600,height:800,marginLeft:12,marginTop:20});});
 it('CF: rejects a foreign page or duplicate word identity as margin evidence',()=>{for(const words of [[{...word,pageIndex:1}],[word,word]])expect(sourceDocxPageSetup({...page,words})?.marginLeft).toBe(72);});
 it('GF: no source transform or detached coordinates retain existing margins',()=>{expect(sourceDocxPageSetup({...page,viewportTransform:undefined})?.marginLeft).toBe(72);expect(sourceDocxPageSetup({...page,words:[{...word,bbox:{...word.bbox,x:200}}]})?.marginLeft).toBe(72);});
});


describe('exclusive physical prose margin ownership',()=>{
 it('CF: two competing blocks cannot both establish a margin',()=>{expect(sourceDocxPageSetup({...page,blocks:[page.blocks[0],{...page.blocks[0],id:'other'}]})?.marginLeft).toBe(72);});
 it('CF: legacy pageNumber must not allow foreign page words',()=>{expect(sourceDocxPageSetup({...page,pageIndex:undefined,pageNumber:2})?.marginLeft).toBe(72);});
 it('CF: duplicated word claims within one block are not source authority',()=>{expect(sourceDocxPageSetup({...page,blocks:[{...page.blocks[0],wordIds:['a','a']}]})?.marginLeft).toBe(72);});
 it('GF: uniquely owned legacy pageNumber resolves correct physical page',()=>{expect(sourceDocxPageSetup({...page,pageIndex:undefined})?.marginLeft).toBe(12);});
 it('GF: native witnessed source geometry is not changed by raster custody rules',()=>{expect(sourceDocxPageSetup({...page,words:[],blocks:[{...page.blocks[0],source:'native-pdf'}]})?.marginLeft).toBe(12);});
});
