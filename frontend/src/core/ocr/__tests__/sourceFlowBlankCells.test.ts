import {describe,it,expect} from 'vitest';
import {projectSourceFlowBlankCells} from '../export/sourceFlowBlankCells';
import type {OcrPageResult,OcrTableBlock,OcrTableCell} from '../types';
const bbox={x:10,y:20,width:50,height:12},cell:OcrTableCell={id:'blank',text:'',confidence:1,bbox,sourceRunIds:[],sourceStyle:{borders:{top:{style:'single',width:.5},bottom:{style:'single',width:.5}}}};
const block:OcrTableBlock={type:'table',id:'table',source:'native-pdf',pageIndex:0,rect:bbox,rows:[{id:'row',cells:[cell]}]};
const page:OcrPageResult={pageIndex:0,pageNumber:1,status:'success',geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,800],blocks:[block]};
const p=(patch:Partial<OcrTableCell>)=>({...page,blocks:[{...block,rows:[{id:'row',cells:[{...cell,...patch}]}]}]});
const read=(page:OcrPageResult)=>(projectSourceFlowBlankCells(page).blocks[0] as OcrTableBlock).rows[0].cells[0];
describe('native blank flow ownership',()=>{
 it('CF1 measured blank cell receives zero invented inset',()=>expect(read(page).sourceStyle?.sourceInsets).toEqual({top:0,bottom:0,left:0,right:0}));
 it('CF2 suppressed or referenced cell stays unchanged',()=>{expect(read(p({sourceVisibility:'suppressed'})).sourceStyle).toEqual(cell.sourceStyle);expect(read({...page,nativeStoredReadingReferences:[{sourcePageIndex:0,blockId:'table',cellId:'blank',ownerRect:bbox,sourceRunIds:['w'],suppressedRunIds:['w'],runRects:[{runId:'w',bbox}]}]}).sourceStyle).toEqual(cell.sourceStyle);});
 it('CF3 ambiguous owner cannot compact',()=>expect(read({...page,blocks:[block,{...block,id:'other'}]}).sourceStyle).toEqual(cell.sourceStyle));
 it('CF4 no inference from text, low confidence or native word custody',()=>{for(const c of [{text:' '},{confidence:.5},{sourceRunIds:['w']},{wordIds:['w']}])expect(read(p(c)).sourceStyle).toEqual(cell.sourceStyle);});
 it('CF5 no inference for missing ruling or spanning source',()=>{expect(read(p({sourceStyle:undefined})).sourceStyle).toBeUndefined();expect(read(p({rowSpan:2})).sourceStyle).toEqual(cell.sourceStyle);});
 it('GF1 original geometry, content and source style immutable',()=>{const before=JSON.stringify(page);projectSourceFlowBlankCells(page);expect(JSON.stringify(page)).toBe(before);});
 it('GF2 non-native/raster and unmeasured pages unchanged',()=>{const raster={...page,blocks:[{...block,source:undefined}]};expect(projectSourceFlowBlankCells(raster)).toBe(raster);const unmeasured={...page,viewportTransform:undefined};expect(projectSourceFlowBlankCells(unmeasured)).toBe(unmeasured);});
});
