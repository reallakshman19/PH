import {describe,it,expect} from 'vitest';
import {importOcrTable} from '../ocrTableImport';
import {ocrTableBlockToWriterTableData} from '../ocrRegionToWriter';
import {createOcrTableReviewModel,ocrTableReviewModelToWriterTableData,updateOcrTableReviewCellText,setOcrTableReviewHeaderMode} from '../ocrTableReviewModel';
import {convertOcrDocumentToWriterElements} from '../ocrDocumentToWriterV2';
import {verifiedTableToWriter} from '../verified-table/verifiedTableToWriter';
import {createOcrRegion} from '../ocrRegionModel';
import {getWriterTableFlowGroups} from '../../writer-v2/export/writerTableFlowAllocator';
import type {OcrTableBlock,OcrTableCell} from '../types';

const cell=(id:string,text:string,x:number,y:number,width=50,height=20,spans:Partial<OcrTableCell>={}):OcrTableCell=>({id,text,confidence:.1,bbox:{x,y,width,height},...spans});
function complex():OcrTableBlock{
 return {id:'table',type:'table',confidence:.1,rect:{x:0,y:0,width:150,height:60},rows:[
  {id:'r0',cells:[cell('head','Schedule',0,40,150,20,{colSpan:3})]},
  {id:'r1',cells:[cell('a','A',0,0,50,40,{rowSpan:2}),cell('b','B',50,20),cell('c','C',100,20)]},
  {id:'r2',cells:[cell('d','D',100,0)]},
 ]};
}
describe('shared OCR table import',()=>{
 it('uses borderless inferred source styling without overriding witnessed source paint or changing ordinary grids',()=>{
  const source=complex();source.id='native-borderless-0-caption';source.source='native-pdf';source.rows[1].cells[0].sourceStyle={fontFamily:'Arial',borders:{bottom:{style:'single',color:'#112233',width:1}}};
  const before=JSON.stringify(source),data=importOcrTable(source).data;
  expect(data.defaultCellStyle?.borders?.top?.style).toBe('none');
  expect(data.rows[1].cells[0].style?.borders?.bottom).toEqual({style:'single',color:'#112233',width:1});
  expect(importOcrTable(complex()).data.defaultCellStyle?.borders?.top?.style).toBe('single');
  expect(JSON.stringify(source)).toBe(before);
 });
 it('retains merged headings, rowspan ownership and sparse column alignment',()=>{
  const source=complex(),data=ocrTableBlockToWriterTableData(source);
  expect(data.hasHeaderRow).toBe(false);
  expect(data.columns).toHaveLength(3);
  expect(data.rows[0].cells[0]).toMatchObject({id:'head',text:'Schedule',colSpan:3});
  expect(data.rows[2].cells[0].mergedInto).toEqual({rowIndex:1,columnIndex:0});
  expect(data.rows[2].cells[1].text).toBe('');
  expect(data.rows[2].cells[2].text).toBe('D');
  expect(getWriterTableFlowGroups(data)).toEqual([{start:0,end:1},{start:1,end:3}]);
 });
 it('recovers a covered row minimum from measured rowspan without inventing uniform row height',()=>{
  const source=complex();source.rows[2].cells=[];source.rows[1].cells[0].bbox.height=52;
  const result=importOcrTable(source).data;
  expect(result.rows[1].height).toBe(20);expect(result.rows[2].height).toBe(32);
  expect(result.rows[2].cells[0].mergedInto).toEqual({rowIndex:1,columnIndex:0});
 });
 it('retains the same topology through optional review, edits and conversion',()=>{
  const source=complex();
  const model=createOcrTableReviewModel(source);
  const edited=updateOcrTableReviewCellText(model,{rowIndex:2,columnIndex:0,text:'Edited A'});
  const result=ocrTableReviewModelToWriterTableData(edited);
  expect(result.rows[1].cells[0].text).toBe('Edited A');
  expect(result.rows[2].cells[2].text).toBe('D');
  expect(result.rows[2].cells[0].mergedInto).toEqual({rowIndex:1,columnIndex:0});
 });
 it('does not drop low-confidence tables during document conversion or fabricate headers',()=>{
  const result=convertOcrDocumentToWriterElements({documentFingerprint:'doc',createdAt:'',engineId:'tesseract-js',profileId:'default',diagnostics:[],pages:[{
    status:'complete',pageIndex:0,pageNumber:1,blocks:[complex()],
  }]},{minConfidence:.99});
  expect(result.tableCount).toBe(1);
  expect(result.elements[0].tableData?.hasHeaderRow).toBe(false);
  expect(result.elements[0].tableData?.rows[0].cells[0].text).toBe('Schedule');
 });
 it('retains low-confidence text during whole-document conversion',()=>{
  const result=convertOcrDocumentToWriterElements({documentFingerprint:'doc',createdAt:'',engineId:'tesseract-js',profileId:'default',diagnostics:[],pages:[{
    status:'partial',pageIndex:0,pageNumber:1,blocks:[{id:'low',type:'paragraph',text:'Available reading',confidence:.1,rect:{x:10,y:10,width:100,height:20}}],
  }]},{minConfidence:.99});
  expect(result.elements[0].plainText).toBe('Available reading');
  expect(result.warnings?.join(' ')).toContain('low-confidence');
 });
 it('preserves all physical texts when inconsistent geometry forces span packing',()=>{
  const source=complex();source.rows[2].cells[0].bbox.x=0;
  const result=importOcrTable(source);
  expect(result.warnings.length).toBeGreaterThan(0);
  expect(result.data.rows.flatMap(row=>row.cells.map(c=>c.text)).filter(Boolean)).toEqual(['Schedule','A','B','C','D']);
 });
 it('retains measured sparse columns when another cell has no geometry',()=>{
  const source=complex();
  source.rows[2].cells.unshift(cell('missing','Recovered B',0,0,0,0));
  const result=importOcrTable(source);
  expect(result.data.columns).toHaveLength(3);
  expect(result.data.rows[2].cells[0].mergedInto).toEqual({rowIndex:1,columnIndex:0});
  expect(result.data.rows[2].cells[1].text).toBe('Recovered B');
  expect(result.data.rows[2].cells[2].text).toBe('D');
 });
 it('does not guess a column for ambiguous unlocated cells',()=>{
  const source=complex();
  source.rows[2].cells=[cell('unknown','Unlocated 99',0,0,0,0)];
  const result=importOcrTable(source);
  expect(result.data.columns).toHaveLength(3);
  expect(result.data.rows[2].cells.slice(1).map(c=>c.text)).toEqual(['','']);
  expect(result.data.rows[3].cells[0]).toMatchObject({id:'unknown',text:'Unlocated 99'});
  expect(result.sources.get('unknown')?.id).toBe('unknown');
  expect(result.warnings.join(' ')).toContain('ambiguous column ownership');
 });
 it('restores original header content as a normal row when header display is disabled',()=>{
  const block=complex();block.rows=[{id:'h',cells:[cell('x','Label',0,20),cell('y','Value',50,20)]},{id:'r',cells:[cell('a','Pipe',0,0),cell('b','001',50,0)]}];
  const model=setOcrTableReviewHeaderMode(createOcrTableReviewModel(block),false);
  const table=ocrTableReviewModelToWriterTableData(model);
  expect(table.hasHeaderRow).toBe(false);expect(table.rows[0].cells.map(c=>c.text)).toEqual(['Label','Value']);
 });
 it('inserts candidate, corrected and unread cells without confirmations',()=>{
  const region=createOcrRegion({id:'r',documentFingerprint:'doc',pageIndex:0,mode:'table',bbox:{x:20,y:30,width:150,height:30}});
  const result=verifiedTableToWriter(region,{width:300,height:60,recognitionStatus:'partial',rows:[[
    {id:'a',text:'OCR',status:'candidate',sourceRect:{x:0,y:0,width:100,height:60}},
    {id:'b',text:'wrong',status:'review-required',sourceRect:{x:100,y:0,width:100,height:60}},
    {id:'c',text:'',status:'unread',sourceRect:{x:200,y:0,width:100,height:60}},
  ]]},entry=>entry.id==='b'?'corrected':entry.text);
  expect(result.element.rect).toEqual(region.bbox);
  expect(result.element.tableData?.rows[0].cells.map(c=>c.text)).toEqual(['OCR','corrected','']);
 });
});

it('CF: inferred borderless pitch retains sparse blank cells without false warning fill',()=>{
 const source:OcrTableBlock={id:'native-borderless-0-pitch',source:'native-pdf',type:'table',rect:{x:0,y:20,width:100,height:90},rows:[20,60,100].map((y,i)=>({id:'row'+i,cells:[cell('a'+i,'TAG'+i,0,y,50,10),cell('b'+i,i===1?'':'12.50',50,y,50,10)]}))};
 const result=importOcrTable(source).data;
 expect(result.rows.map(r=>r.height)).toEqual([40,40,10]);
 expect(result.rows[1].cells[1].text).toBe('');expect(result.rows[1].cells[1].style?.backgroundColor).toBeUndefined();
 expect(result.rows[0].cells[1].style?.backgroundColor).toBe('#FEF3C7');
 expect(importOcrTable({...source,id:'ordinary'}).data.rows.map(r=>r.height)).toEqual([10,10,10]);
});

it('CF: inferred raster row bands retain physical pitch and word-owned horizontal clearance',()=>{
 const source:OcrTableBlock={id:'raster-table',type:'table',rowGeometry:'ink-bands',rect:{x:0,y:20,width:100,height:90},rows:[20,60,100].map((y,i)=>({id:'r'+i,cells:[cell('a'+i,'TAG'+i,0,y,50,10,{wordIds:['wa'+i],inferredInkLeft:3}),cell('b'+i,i===1?'':'−12.50',50,y,50,10,{wordIds:i===1?[]:['wb'+i],inferredInkLeft:17})]}))};
 const data=importOcrTable(source).data;
 expect(data.rows.map(r=>r.height)).toEqual([40,40,10]);expect(data.rows[0].cells[1].style?.sourceInsets?.left).toBe(17);expect(data.rows[0].cells[1].text).toBe('−12.50');expect(data.rows[1].cells[1].style?.sourceInsets).toBeUndefined();
 const ruled=importOcrTable({...source,source:'native-pdf'}).data;
 expect(ruled.rows.map(r=>r.height)).toEqual([10,10,10]);expect(ruled.rows[0].cells[1].style?.sourceInsets).toBeUndefined();
});
it('GF: absent word ownership or invalid ink clearance never creates positioned text',()=>{
 const source:OcrTableBlock={id:'raster',type:'table',rowGeometry:'ink-bands',rect:{x:0,y:0,width:100,height:40},rows:[{id:'r',cells:[cell('a','A',0,0,50,10,{inferredInkLeft:10}),cell('b','B',50,0,50,10,{wordIds:['b'],inferredInkLeft:60})]}]};
 expect(importOcrTable(source).data.rows[0].cells.every(c=>!c.style?.sourceInsets)).toBe(true);
});
