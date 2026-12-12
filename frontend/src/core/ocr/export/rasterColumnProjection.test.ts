import {describe,it,expect} from 'vitest';
import {projectRasterSourceColumns} from './rasterColumnProjection';
import {captureRasterWordEvidence} from '../engines/rasterSymbolEvidence';
import type {OcrPageResult,OcrWord,OcrBlock} from '../types';
const transform=[1,0,0,-1,0,842] as const;
function fixture():OcrPageResult{
 const words:OcrWord[]=[],blocks:OcrBlock[]=[];
 for(const [lane,x] of [48,308].entries())for(let i=0;i<3;i++){
  const y=100+40*i,id='b'+lane+i,text='Reading'+i,rect={x,y:842-y-16,width:236,height:16};
  const rasterEvidence=captureRasterWordEvidence(text,[{text,bbox:{x0:x,y0:y,x1:x+236,y1:y+16},confidence:90}],transform);
  words.push({id:id+'w',pageIndex:0,blockId:id,text,normalizedText:text.toLowerCase(),bbox:rect,confidence:.9,rasterEvidence});
  blocks.push({id,type:'paragraph',text,rect,wordIds:[id+'w']});
 }
 return {pageIndex:0,pageNumber:1,width:595,height:842,status:'success',pageType:'scanned',geometryProvenance:'pdf-user-space-v2',viewportTransform:transform,words,blocks};
}
describe('source-layout columns from current raster observations',()=>{
 it('CF1 single scanned page without furniture has native two-column geometry',()=>{const p=fixture(),r=projectRasterSourceColumns(p)!;expect(r.columns.size).toBe(6);expect([...r.columns.values()]).toEqual([0,0,0,1,1,1]);expect(r.setup.sourceDocxColumns).toEqual({left:48,right:308,width:236,gap:24});expect(r.ids.size).toBe(0);});
 it('CF2 crossing body paragraph must not be reclassified as header',()=>{const p=fixture();p.blocks[0].rect={...p.blocks[0].rect,width:480};expect(projectRasterSourceColumns(p)).toBeUndefined();});
 it('CF3 stale or absent source observations cannot support raster column projection',()=>{const p=fixture();p.words![0].text='Edited';expect(projectRasterSourceColumns(p)).toBeUndefined();});
 it('CF4 repeated physical word claims cannot produce duplicate columns',()=>{const p=fixture();p.blocks[1].wordIds=p.blocks[0].wordIds;expect(projectRasterSourceColumns(p)).toBeUndefined();});
 it('CF5 missing transform, misplaced word or native page retains established path',()=>{const p=fixture();p.words![0].bbox={...p.words![0].bbox,x:500};expect(projectRasterSourceColumns(p)).toBeUndefined();const q=fixture();delete q.viewportTransform;expect(projectRasterSourceColumns(q)).toBeUndefined();const r=fixture();r.pageType='bornDigital';expect(projectRasterSourceColumns(r)).toBeUndefined();});
 it('GF1 source and optional existing furniture unchanged',()=>{const p=fixture(),before=JSON.stringify(p),f={ids:new Set<string>(),duplicateIds:new Set<string>(),setup:{runningHeader:'Existing'}};const r=projectRasterSourceColumns(p,f);expect(r?.setup.runningHeader).toBe('Existing');expect(JSON.stringify(p)).toBe(before);expect(f.ids.size).toBe(0);});
 it('GF2 ordinary single column remains editable on existing projection',()=>{const p=fixture();p.blocks=p.blocks.slice(0,3);p.words=p.words?.slice(0,3);expect(projectRasterSourceColumns(p)).toBeUndefined();});
});
