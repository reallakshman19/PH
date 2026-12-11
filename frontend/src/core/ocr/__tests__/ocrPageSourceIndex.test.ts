import {describe,it,expect} from 'vitest';
import {sourceUnrepresentedText} from '../ocrPageSourceIndex';
import type {OcrPageResult,OcrWord} from '../types';
const rect={x:10,y:20,width:100,height:10};
const w=(id:string,text:string):OcrWord=>({id,text,normalizedText:text,pageIndex:0,confidence:.8,bbox:rect});
const page:OcrPageResult={pageNumber:1,pageIndex:0,status:'success',geometryProvenance:'pdf-user-space-v2',words:[w('a','−12.50'),w('b','001.50')],lines:[{id:'line',pageIndex:0,text:'−12.50 001.50',bbox:rect,confidence:.8,wordIds:['a','b'],blockId:'table'}],blocks:[{id:'table',type:'table',rect,rows:[{id:'r',cells:[{id:'c',text:'−12.50',confidence:.8,bbox:rect,wordIds:['a']}]}],text:'−12.50'}]};
describe('partially owned source recovery',()=>{
 it('CF recovers only the omitted reading even with stale engine block link',()=>{expect(sourceUnrepresentedText(page)).toEqual(['001.50']);});
 it('CF does not turn a foreign word into positioned evidence',()=>{expect(sourceUnrepresentedText({...page,words:[page.words![0],{...page.words![1],pageIndex:1}]})).toEqual(['Partially owned reading — inspect source: −12.50 001.50']);});
 it('CF preserves ambiguous duplicate reading for review instead of selecting a duplicate',()=>{expect(sourceUnrepresentedText({...page,words:[...page.words!,w('b','10')]})).toEqual(['Partially owned reading — inspect source: −12.50 001.50']);});
 it('GF retains genuine orphan source text once',()=>{expect(sourceUnrepresentedText({...page,words:[...page.words!,w('z','Independent note')]})).toEqual(['001.50','Independent note']);});
 it('GF fully claimed line needs no recovery',()=>{expect(sourceUnrepresentedText({...page,blocks:[{...page.blocks[0],wordIds:['a','b']}]})).toEqual([]);});
});
