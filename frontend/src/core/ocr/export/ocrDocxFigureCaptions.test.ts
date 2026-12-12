import {describe,it,expect} from 'vitest';
import {associateDocxFigureCaptions} from './ocrDocxFigureCaptions';
import type {OcrAnyBlock,OcrPageResult} from '../types';
const figure:OcrAnyBlock={id:'figure',type:'figure',rect:{x:100,y:500,width:200,height:160}};
const caption:OcrAnyBlock={id:'caption',type:'caption',text:'Figure 1. Measured source caption.',nativeFontSizePt:9,rect:{x:110,y:481,width:180,height:20}};
const page:OcrPageResult={pageIndex:0,pageNumber:1,status:'success',geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,842],blocks:[figure,caption]};
const pair=(blocks:OcrAnyBlock[],ids=['figure'],source=page)=>associateDocxFigureCaptions(source,blocks,new Set(ids));
describe('measured figure/caption edge overlap',()=>{
 it('CF1 measured 1pt overlap retains the complete caption',()=>expect(pair([figure,caption]).get('figure')).toBe(caption));
 it('CF2 excessive overlap is not associated',()=>expect(pair([figure,{...caption,rect:{...caption.rect,y:490}}]).size).toBe(0));
 it('CF3 no font evidence does not relax raster geometry',()=>expect(pair([figure,{...caption,nativeFontSizePt:undefined}]).size).toBe(0));
 it('CF4 competing figure in the same lane remains ambiguous',()=>expect(pair([{...figure,id:'other'},figure,caption],['other','figure']).size).toBe(0));
 it('CF5 intervening prose, wrong column or absent transform does not associate',()=>{expect(pair([figure,{...caption,id:'prose',type:'paragraph'},caption]).size).toBe(0);expect(pair([figure,{...caption,rect:{...caption.rect,x:400}}]).size).toBe(0);expect(pair([figure,caption],['figure'],{...page,viewportTransform:undefined}).size).toBe(0);});
 it('GF1 ordinary nonoverlapping adjacent caption stays supported',()=>expect(pair([figure,{...caption,rect:{...caption.rect,y:477}}]).size).toBe(1));
 it('GF2 no mutation of source records',()=>{const before=JSON.stringify(page);pair([figure,caption]);expect(JSON.stringify(page)).toBe(before);});
});
