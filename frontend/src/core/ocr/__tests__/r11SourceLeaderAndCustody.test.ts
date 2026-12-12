import {describe,it,expect} from 'vitest';
import {sourceLeaderProjection} from '../export/sourceLeaderProjection';
import {hasFullySuppressedGridCustody} from '../suppressedGridCustody';
import {sourceTextEditorState} from '../nativeOcrTextRuns';
import {createSkippedPageResult} from '../ocrJobPageResults';
import type {OcrPageResult,OcrTableBlock,OcrAnyBlock} from '../types';
const page=(blocks:OcrAnyBlock[]=[]):OcrPageResult=>({pageIndex:0,pageNumber:1,status:'success',pageType:'bornDigital',geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,800],width:600,height:800,blocks});
const grid:OcrTableBlock={id:'t',type:'table',rect:{x:20,y:20,width:200,height:40},rows:[0,1].map(i=>({id:'r'+i,cells:[0,1].map(j=>({id:'c'+i+j,bbox:{x:20+j*100,y:20+i*20,width:100,height:20},text:'',confidence:100,sourceVisibility:'suppressed' as const}))}))};
const ownerPage=()=>({...page([grid]),nativeStoredReadingReferences:grid.rows.flatMap(row=>row.cells.map(cell=>({sourcePageIndex:0,blockId:'t',cellId:cell.id,ownerRect:cell.bbox,sourceRunIds:[cell.id],suppressedRunIds:[cell.id],runRects:[{runId:cell.id,bbox:cell.bbox}]})))});
const leaderPage=()=>{
 const blocks:OcrAnyBlock[]=[0,1,2].map(i=>{const text='Section '+(i+1)+' ........ '+(i+7);return {id:'b'+i,type:'paragraph',source:'native-pdf',rect:{x:90,y:700-i*20,width:430,height:10},text,lineIds:['l'+i],nativeTextRuns:[{text}]};});
 return {...page(blocks),lines:blocks.map((b,i)=>({id:'l'+i,pageIndex:0,text:b.text!,bbox:b.rect,confidence:100,wordIds:[]}))};
};
describe('R11 source-custody and semantic projection',()=>{
 it('CF1 fully suppressed exact grid has structural custody without a visible anchor',()=>expect(hasFullySuppressedGridCustody(ownerPage(),grid,grid)).toBe(true));
 it('CF2 true empty form and foreign or competing references cannot authorize transfer',()=>{
  expect(hasFullySuppressedGridCustody(page([grid]),grid,grid)).toBe(false);
  const p=ownerPage();p.nativeStoredReadingReferences[0].sourcePageIndex=1;
  expect(hasFullySuppressedGridCustody(p,grid,grid)).toBe(false);
  const duplicate=ownerPage();duplicate.nativeStoredReadingReferences.push(duplicate.nativeStoredReadingReferences[0]);
  expect(hasFullySuppressedGridCustody(duplicate,grid,grid)).toBe(false);
 });
 it('CF3 altered cell footprint never anchors all suppressed table',()=>{
  const scan=structuredClone(grid);scan.rows[0].cells[0].bbox.x+=50;
  expect(hasFullySuppressedGridCustody(ownerPage(),grid,scan)).toBe(false);
 });
 it('CF4 measured leader lane produces editable tabs, no source mutation',()=>{
  const p=leaderPage(),before=JSON.stringify(p),projected=sourceLeaderProjection(p);
  expect(projected.size).toBe(3);const entry=projected.get('b0')!;
  expect(entry.text).toBe('Section 1\t7');expect(entry.tabPosition).toBe(448);
  const state=JSON.parse(sourceTextEditorState(entry.block,entry.text,false,entry.tabPosition)!);
  expect(state.root.children[0].$.writerTypography).toContain('right dot');
  expect(JSON.stringify(p)).toBe(before);
 });
 it('CF5 isolated and mismatched physical line readings preserve literal text',()=>{
  const p=leaderPage();expect(sourceLeaderProjection({...p,blocks:p.blocks.slice(0,1)}).size).toBe(0);
  p.lines[0].text='different';expect(sourceLeaderProjection(p).size).toBe(0);
 });
 it('GF1 structured no-word page survives native skip',()=>{
  const p=ownerPage();
  const result=createSkippedPageResult({pageIndex:0,width:600,height:800,profileId:'clean-scan',diagnostics:[],nativePageResult:p});
  expect(result.blocks).toEqual(p.blocks);expect(result.nativeStoredReadingReferences).toHaveLength(4);
 });
 it('GF2 ordinary non-leader prose is untouched',()=>{
  const p=leaderPage();p.blocks[0].text='Engineering pressure 3.14';expect(sourceLeaderProjection(p).size).toBe(0);
 });
});
