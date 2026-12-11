import {describe,it,expect} from 'vitest';
import {projectSourceCellInk} from '../export/sourceCellInkProjection';
import type {OcrPageResult,OcrTableBlock,OcrWord} from '../types';
const box={x:10,y:20,width:90,height:20},word:OcrWord={id:'w',pageIndex:0,text:'-001.50',normalizedText:'-001.50',confidence:1,bbox:{x:42,y:24,width:25,height:9},source:'native-pdf',blockId:'t'};
const measuredStyle={borders:{top:{style:'single' as const,width:.5},bottom:{style:'single' as const,width:.5}}};
const block:OcrTableBlock={id:'t',type:'table',source:'native-pdf',pageIndex:0,rect:box,rows:[{id:'r',cells:[{id:'c',text:word.text,bbox:box,confidence:1,sourceRunIds:['w'],sourceStyle:measuredStyle}]}]};
const page:OcrPageResult={pageIndex:0,pageNumber:1,status:'success',width:600,height:800,geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,800],words:[word],blocks:[block]};
const cell=(p:OcrPageResult)=> (projectSourceCellInk(p).blocks[0] as OcrTableBlock).rows[0].cells[0];
describe('exclusive source cell ink projection',()=>{
 it('CF1 exact measured left clearance on unknown alignment',()=>expect(cell(page).sourceStyle).toMatchObject({sourceAlignment:'left',sourceInsets:{left:32,right:0}}));
 it('CF2 rejects duplicate run ownership',()=>expect(cell({...page,words:[word,word]}).sourceStyle).toEqual(measuredStyle));
 it('CF3 rejects foreign physical owner',()=>expect(cell({...page,words:[{...word,pageIndex:2}]}).sourceStyle).toEqual(measuredStyle));
 it('CF4 rejects changed source reading',()=>expect(cell({...page,words:[{...word,text:'different'}]}).sourceStyle).toEqual(measuredStyle));
 it('CF5 rejects competing cell owner',()=>expect(cell({...page,blocks:[block,{...block,id:'other'}]}).sourceStyle).toEqual(measuredStyle));
 it('CF6 allows only measured border tolerance and rejects borderless rows',()=>{expect(cell({...page,words:[{...word,bbox:{...word.bbox,y:19.6}}]}).sourceStyle?.sourceInsets?.left).toBe(32);expect(cell({...page,words:[{...word,bbox:{...word.bbox,y:19}}]}).sourceStyle).toEqual(measuredStyle);const borderless={...block,rows:[{id:'r',cells:[{...block.rows[0].cells[0],sourceStyle:undefined}]}]};expect(cell({...page,blocks:[borderless]}).sourceStyle).toBeUndefined();});
 it('GF1 retains authored alignment and source record',()=>{const before=JSON.stringify(page);projectSourceCellInk(page);expect(JSON.stringify(page)).toBe(before);const b={...block,rows:[{id:'r',cells:[{...block.rows[0].cells[0],sourceStyle:{alignment:'center' as const}}]}]};expect(cell({...page,blocks:[b]}).sourceStyle).toEqual({alignment:'center'});});
 it('GF2 no projection for suppressed or blank cell',()=>{for(const patch of [{sourceVisibility:'suppressed' as const},{text:''}]){const b={...block,rows:[{id:'r',cells:[{...block.rows[0].cells[0],...patch}]}]};expect(cell({...page,blocks:[b]}).sourceStyle).toEqual(measuredStyle);}});
});
