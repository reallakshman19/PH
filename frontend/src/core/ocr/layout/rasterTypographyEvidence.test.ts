import {describe,it,expect} from 'vitest';
import {createRasterTypographyEvidence} from './rasterTypographyEvidence';
import type {OcrPageResult,OcrAnyBlock,OcrWord} from '../types';
function fixture(){
 const rect={x:10,y:50,width:100,height:40};
 const words:OcrWord[]=[{id:'a',pageIndex:0,text:'Source',normalizedText:'source',confidence:.9,bbox:{x:12,y:72,width:28,height:10}},{id:'b',pageIndex:0,text:'reading',normalizedText:'reading',confidence:.9,bbox:{x:12,y:55,width:32,height:10}}];
 const block:OcrAnyBlock={id:'p',type:'paragraph',rect,text:'Source reading',wordIds:['a','b'],lineIds:['l1','l2']};
 const page:OcrPageResult={pageIndex:0,pageNumber:1,status:'success',pageType:'scanned',geometryProvenance:'pdf-user-space-v2',width:120,height:100,viewportTransform:[1,0,0,-1,0,100],words,lines:words.map((w,i)=>({id:'l'+(i+1),text:w.text,pageIndex:0,confidence:.9,bbox:w.bbox,wordIds:[w.id]})),blocks:[block]};
 return {page,block};
}
describe('raster physical typography evidence',()=>{
 it('CF1 records uniquely owned source lines in display order',()=>{const {page,block}=fixture();const e=createRasterTypographyEvidence(page)(block).rasterText;expect(e?.lines.map(l=>l.text)).toEqual(['Source','reading']);expect(e?.lines[0].box.y).toBe(18);});
 it('CF2 edited literal retains ordinary layout',()=>{const {page,block}=fixture();expect(createRasterTypographyEvidence(page)({...block,text:'Different reading'})).toEqual({});});
 it('CF3 duplicate source claims cannot authorize measured typography',()=>{const {page,block}=fixture();page.blocks.push({...block,id:'other'});expect(createRasterTypographyEvidence(page)(block)).toEqual({});});
 it('CF4 crossing or missing word cannot authorize a line',()=>{const {page,block}=fixture();page.words![0].bbox.x=0;expect(createRasterTypographyEvidence(page)(block)).toEqual({});});
 it('CF5 repeated line identity is rejected',()=>{const {page,block}=fixture();block.lineIds=['l1','l1'];expect(createRasterTypographyEvidence(page)(block)).toEqual({});});
 it('GF1 native/mixed or missing coordinate transform keeps existing path',()=>{const {page,block}=fixture();expect(createRasterTypographyEvidence({...page,pageType:'mixed'})(block)).toEqual({});expect(createRasterTypographyEvidence({...page,viewportTransform:undefined})(block)).toEqual({});});
 it('GF2 original source objects remain unchanged',()=>{const {page,block}=fixture(),before=JSON.stringify(page);createRasterTypographyEvidence(page)(block);expect(JSON.stringify(page)).toBe(before);});
});
