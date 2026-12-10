import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {listOcrReviewTables} from '../selectOcrReviewTable';
import {createOcrTableReviewModel,updateOcrTableReviewCellText,renameOcrTableReviewColumn,ocrTableReviewModelToWriterTableData} from '../ocrTableReviewModel';
import {collectTableReviewCorrections,mergeTableReviewCorrections} from '../ocrTableReviewCorrections';
import {applyOcrCorrectionsToDocument,createOcrCorrection,upsertOcrCorrection} from '../ocrCorrections';
import {exportOcrDocumentDocx} from '../export/exportOcrDocumentDocx';
import {exportOcrToJson,exportOcrToPlainText,exportOcrToMarkdown} from '../export/ocrStructuredDocumentExporter';
import {convertOcrDocumentToWriterElements} from '../ocrDocumentToWriterV2';
import {writerElementsToPortableBlocks,writerElementsToPortableBlocksAsync} from '../../writer-v2/export/docx/writerElementsToPortableBlocks';
import type {OcrDocumentResult,OcrPageResult,OcrTableBlock} from '../types';
const rect={x:20,y:20,width:120,height:30},now='2026-12-10T00:00:00Z';
const table=(id:string,value:string):OcrTableBlock=>({id,type:'table',rect,rows:[
 {id:'h',cells:[{id:id+'-h',text:'Measured',confidence:1,bbox:{...rect,y:50}}]},
 {id:'r',cells:[{id:id+'-v',text:value,confidence:1,bbox:rect}]},
]});
const page=(index:number,blocks:OcrPageResult['blocks']):OcrPageResult=>({pageIndex:index,pageNumber:index+1,pageId:'p'+index,status:'success',blocks});
const doc=(pages:OcrPageResult[]):OcrDocumentResult=>({documentFingerprint:'engineering-doc',createdAt:now,engineId:'native',profileId:'default',diagnostics:[],pages});
describe('DOCX mega batch shared source foundation',()=>{
 it('lists all tables in captured page order without losing physical ownership',()=>{
  const raw=doc([page(8,[table('c','C')]),page(4,[table('a','A'),table('b','B')])]);
  expect(listOcrReviewTables(raw,[4,8]).map(t=>[t.block.pageIndex,t.block.id])).toEqual([[4,'a'],[4,'b'],[8,'c']]);
 });
 it('persists source-backed header and body edits into derived OCR and actual DOCX',async()=>{
  const raw=doc([page(4,[table('a','001'),table('b','999')])]),before=JSON.stringify(raw);
  const reviewed=listOcrReviewTables(raw,[4])[0].block;
  const model=renameOcrTableReviewColumn(updateOcrTableReviewCellText(createOcrTableReviewModel(reviewed),{rowIndex:0,columnIndex:0,text:'002'}),{columnIndex:0,label:'Pressure'});
  const edits=collectTableReviewCorrections(raw,reviewed,model,[],now);
  expect(edits.corrections.map(c=>[c.targetId,c.correctedText])).toEqual([['a-h','Pressure'],['a-v','002']]);
  const derived=applyOcrCorrectionsToDocument(raw,mergeTableReviewCorrections([],edits.corrections));
  expect(derived.pages[0].blocks[1].rows?.[1].cells[0].text).toBe('999');
  const output=await exportOcrDocumentDocx(derived);
  const xml=await (await JSZip.loadAsync(output.bytes)).file('word/document.xml')!.async('string');
  expect(xml).toContain('Pressure');expect(xml).toContain('002');expect(xml).toContain('999');expect(xml).not.toContain('>001<');
  expect(JSON.stringify(raw)).toBe(before);
 });
 it('does not transfer a correction to another physical page or another target type',()=>{
  const raw=doc([page(4,[table('a','001'),{id:'a-v',type:'paragraph',text:'Same ID prose',rect}])]);
  const common={documentFingerprint:raw.documentFingerprint,pageIndex:4,targetId:'a-v',bbox:rect,now};
  const cell=createOcrCorrection({...common,id:'cell',pageId:'p4',targetType:'tableCell',originalText:'001',correctedText:'002'});
  const block=createOcrCorrection({...common,id:'block',pageId:'p4',targetType:'block',originalText:'Same ID prose',correctedText:'Edited prose'});
  const foreign=createOcrCorrection({...common,id:'foreign',pageId:'p8',targetType:'tableCell',originalText:'001',correctedText:'999'});
  const corrections=[cell,block,foreign].reduce((all,c)=>upsertOcrCorrection(all,c),[] as typeof cell[]);
  const derived=applyOcrCorrectionsToDocument(raw,corrections);
  expect(derived.pages[0].blocks[0].rows?.[1].cells[0].text).toBe('002');
  expect(derived.pages[0].blocks[1].text).toBe('Edited prose');
  expect(derived.diagnostics.map(d=>d.correctionId)).not.toContain('foreign');
 });
 it('keeps conflicting physical page readings in all four document output routes',async()=>{
  const raw=doc([page(4,[table('a','001')]),page(4,[table('a','999')])]);
  expect(exportOcrToPlainText(raw)).toContain('999');
  expect(exportOcrToMarkdown(raw)).toContain('999');
  const ast=JSON.parse(exportOcrToJson(raw));expect(ast.pages[0].sourceAlternatives[0].blocks[0].rows[1].cells[0].text).toBe('999');
  const out=await exportOcrDocumentDocx(raw),xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
  expect(xml).toContain('999');expect(xml).toContain('conflicting source reading');
 });
 it('retains orphan lines and words when a partial structured page already contains other blocks',async()=>{
  const rect={x:20,y:20,width:80,height:12};
  const p=page(4,[{id:'body',type:'paragraph',text:'Known value',rect,wordIds:['known']}]);
  p.lines=[{id:'lost-line',text:'Lost line 273',pageIndex:4,bbox:rect,confidence:1,wordIds:['line-word']}];
  p.words=[{id:'known',text:'Known value',normalizedText:'known value',pageIndex:4,bbox:rect,confidence:1,blockId:'body'},
   {id:'line-word',text:'Lost line 273',normalizedText:'lost line 273',pageIndex:4,bbox:rect,confidence:1,lineId:'lost-line'},
   {id:'orphan',text:'Unrepresented 518',normalizedText:'unrepresented 518',pageIndex:4,bbox:rect,confidence:1}];
  const raw=doc([p]),before=JSON.stringify(raw);
  const out=await exportOcrDocumentDocx(raw),xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
  for(const token of ['Known value','Lost line 273','Unrepresented 518']){
   expect(xml.split(token)).toHaveLength(2);
   expect(exportOcrToPlainText(raw).split(token)).toHaveLength(2);
   expect(exportOcrToMarkdown(raw).split(token)).toHaveLength(2);
  }
  expect(JSON.stringify(raw)).toBe(before);
 });
 it('retains rich source header as a real editable row rather than losing script formatting',async()=>{
  const t=table('unit','001');t.rows[0].cells[0].text='cm3';
  t.rows[0].cells[0].runs=[{text:'cm'},{text:'3',script:'super'}];
  const model=createOcrTableReviewModel(t),data=ocrTableReviewModelToWriterTableData(model);
  expect(data.hasHeaderRow).toBe(false);
  expect(data.rows[0].cells[0].runs?.some(r=>r.text==='3'&&r.script==='super')).toBe(true);
 });
 it('cooperative projection matches synchronous result and cancels between physical pages',async()=>{
  const elements=convertOcrDocumentToWriterElements(doc(Array.from({length:10},(_,i)=>page(i,[table('t'+i,String(i))])))).elements;
  expect(await writerElementsToPortableBlocksAsync(elements,undefined,10)).toEqual(writerElementsToPortableBlocks(elements,undefined,10));
  const controller=new AbortController();
  const pending=writerElementsToPortableBlocksAsync(elements,undefined,10,controller.signal);
  controller.abort();await expect(pending).rejects.toMatchObject({code:'OPERATION_CANCELLED'});
 });
});
