import {describe,it,expect} from 'vitest';
import {measureRasterRegions,reconcileRasterProse,rasterBodyPlan,rasterFigureLabelOwners} from './rasterRegionModel';
import type {OcrPageResult,OcrWord,OcrLine,OcrAnyBlock,OcrTableBlock} from '../types';
function page():OcrPageResult{
 const words:OcrWord[]=[],lines:OcrLine[]=[],blocks:OcrAnyBlock[]=[];
 for(const [lane,x] of [48,308].entries())for(let b=0;b<3;b++){
  const blockId='p'+lane+b,ids:string[]=[],lineIds:string[]=[];
  for(let j=0;j<3;j++){
   const text=['A physical source provides measured line evidence','needed to understand the original engineering drawing','and its connections with the other members.'][j],y=100+b*100+j*13,lineId=blockId+'l'+j;
   const bbox={x,y:842-y-10,width:215,height:10},wordIds=text.split(' ').map((word,k)=>{const id=lineId+'w'+k;words.push({id,pageIndex:0,text:word,normalizedText:word.toLowerCase(),bbox:{x:x+k*20,y:bbox.y,width:15,height:10},confidence:.9,lineId,blockId});return id;});
   lines.push({id:lineId,pageIndex:0,text,bbox,wordIds,blockId,confidence:.9});ids.push(...wordIds);lineIds.push(lineId);
  }
  blocks.push({id:blockId,type:'paragraph',rect:{x,y:842-(100+b*100)-36,width:215,height:36},text:lines.filter(l=>l.blockId===blockId).map(l=>l.text).join(' '),wordIds:ids,lineIds});
 }
 return {pageNumber:1,pageIndex:0,status:'success',pageType:'scanned',geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,842],width:595,height:842,words,lines,blocks};
}
describe('common source region arbitration',()=>{
 it('CF1 witnesses two lanes from line geometry',()=>{const p=page();expect(measureRasterRegions(p)).toBeDefined();expect(rasterBodyPlan(p)?.columns.size).toBe(6);});
 it('CF2 restores all words from a competing cross-lane table',()=>{const p=page(),owned=[p.blocks[0],p.blocks[3]],ids=owned.flatMap(b=>b.wordIds??[]);const t:OcrTableBlock={id:'table',type:'table',rect:{x:48,y:706,width:475,height:36},rows:[],wordIds:ids};p.blocks=p.blocks.filter(b=>!owned.includes(b)).concat(t);const r=reconcileRasterProse(p);expect(r.blocks.some(b=>b.type==='table')).toBe(false);expect(r.blocks.flatMap(b=>b.wordIds??[]).sort()).toEqual(p.blocks.flatMap(b=>b.wordIds??[]).sort());});
 it('CF3 measured grid and local table are not reclassified',()=>{const p=page(),model=measureRasterRegions(p)!;const ids=p.blocks.flatMap(b=>b.wordIds??[]);const t:OcrTableBlock={id:'table',type:'table',source:'ocr-straight-rules',rect:{x:48,y:500,width:475,height:250},wordIds:ids,rows:[]};expect(model.conflict(t)).toBe(false);expect(model.conflict({...t,source:undefined,rect:{x:48,y:500,width:215,height:250}})).toBe(false);});
 it('CF4 only successful contained labels, not caption or crossing words',()=>{const p=page(),w=p.words![0];p.blocks=[{id:'label',type:'paragraph',text:w.text,wordIds:[w.id],rect:w.bbox}];p.sourceImageRegions=[{...w.bbox}];expect(rasterFigureLabelOwners(p,new Set([0])).has('label')).toBe(true);expect(rasterFigureLabelOwners(p,new Set()).size).toBe(0);p.blocks[0].type='caption';expect(rasterFigureLabelOwners(p,new Set([0])).size).toBe(0);});
 it('CF5 one-column input cannot manufacture a gutter',()=>{const p=page();p.lines=p.lines!.filter(l=>l.bbox.x<300);expect(measureRasterRegions(p)).toBeUndefined();});
 it('GF1 preserves source evidence and native/mixed pages',()=>{const p=page(),before=JSON.stringify(p);measureRasterRegions(p);rasterBodyPlan(p);reconcileRasterProse(p);expect(JSON.stringify(p)).toBe(before);expect(measureRasterRegions({...p,pageType:'mixed'})).toBeUndefined();});
 it('GF2 no source transform or ambiguous short labels retains ordinary export',()=>{const p=page();expect(measureRasterRegions({...p,viewportTransform:undefined})).toBeUndefined();p.sourceImageRegions=[p.blocks[0].rect,p.blocks[0].rect];expect(rasterFigureLabelOwners(p,new Set([0,1])).size).toBe(0);});
});
