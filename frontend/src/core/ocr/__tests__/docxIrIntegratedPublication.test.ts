import {associateDocxFigureCaptions} from '../export/ocrDocxFigureCaptions';
import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {exportOcrDocumentDocx} from '../export/exportOcrDocumentDocx';
import {convertOcrDocumentToWriterElements} from '../ocrDocumentToWriterV2';
import {tableDataToPortableBlock} from '../../writer-v2/export/docx/tableDataToPortableBlocks';
import {buildWriterDocxDocument} from '../../writer-v2/export/docx/buildWriterDocxDocument';
import {createWriterDocxAssetResolver} from '../../writer-v2/export/docx/writerDocxAssetResolver';
import type {OcrPageResult,OcrDocumentResult,OcrTableBlock} from '../types';
const rect={x:30,y:30,width:200,height:20};
const page=(pageIndex:number,text:string,width=612,height=792):OcrPageResult=>({status:'complete',pageIndex,pageNumber:pageIndex+1,width,height,geometryProvenance:'pdf-user-space-v2',blocks:[{id:'body',type:'paragraph',rect,text}]});
const doc=(pages:OcrPageResult[]):OcrDocumentResult=>({documentFingerprint:'integrated-source',createdAt:'2026-12-10T00:00:00Z',engineId:'tesseract-js',profileId:'default',pages,diagnostics:[]});
const xml=async(bytes:Uint8Array)=>(await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string');
describe('DOCX integrated publication packages',()=>{
 it('C1 retains selected source content once with unlocated text and duplicate advisory',async()=>{
  const p={...page(6,'Owner text'),unlocatedText:['Unpositioned engineering reading']};
  const source=doc([p,{...p}]),before=JSON.stringify(source);
  const out=await exportOcrDocumentDocx(source);
  const content=await xml(out.bytes);
  expect(content.match(/Owner text/g)).toHaveLength(1);
  expect(content.match(/Unpositioned engineering reading/g)).toHaveLength(1);
  expect(out.sourcePageCount).toBe(1);
  expect(out.warnings.join(' ')).toContain('Duplicate physical OCR');
  expect(JSON.stringify(source)).toBe(before);
 });
 it('keeps distinct duplicate readings in a labelled editable recovery paragraph',async()=>{
  const first=page(6,'Primary source 21'),alternate=page(6,'Alternate source 99');
  const source=doc([first,{...first},alternate,{...alternate}]);
  const projected=convertOcrDocumentToWriterElements(source);
  expect(projected.sourceAlternatives?.get(6)).toEqual([alternate]);
  const out=await exportOcrDocumentDocx(source);
  const content=await xml(out.bytes);
  expect(out.sourcePageCount).toBe(1);
  expect(content.match(/Primary source 21/g)).toHaveLength(1);
  expect(content.match(/Alternate source 99/g)).toHaveLength(1);
  expect(content).toContain('conflicting source reading 1');
 });
 it('C2 publishes distinct source sheet sizes only when selected',async()=>{
  const source=doc([page(0,'Portrait'),page(1,'Landscape',842,595)]);
  const out=await exportOcrDocumentDocx(source,undefined,{preserveSourcePageGeometry:true});
  const content=await xml(out.bytes);
  expect(content.match(/<w:sectPr[ >]/g)).toHaveLength(2);
  expect(content).toMatch(/<w:pgSz[^>]*w:w="12240"[^>]*w:h="15840"|<w:pgSz[^>]*w:h="15840"[^>]*w:w="12240"/);
  expect(content).toMatch(/<w:pgSz[^>]*w:w="16840"[^>]*w:h="11900"|<w:pgSz[^>]*w:h="11900"[^>]*w:w="16840"/);
  expect((await xml((await exportOcrDocumentDocx(source)).bytes)).match(/<w:sectPr[ >]/g)).toHaveLength(1);
 });
 it('C3 keeps measured merged grid and nested native tables editable',async()=>{
  const table:OcrTableBlock={id:'table',type:'table',rect:{x:0,y:0,width:150,height:60},rows:[{id:'head',cells:[{id:'h',text:'Combined',confidence:1,colSpan:2,bbox:{x:0,y:30,width:150,height:30}}]},{id:'row',cells:[{id:'a',text:'A',confidence:1,bbox:{x:0,y:0,width:50,height:30}},{id:'b',text:'B',confidence:1,bbox:{x:50,y:0,width:100,height:30}}]}]};
  const source=doc([{...page(0,'unused'),blocks:[table]}]);
  const portable=tableDataToPortableBlock(convertOcrDocumentToWriterElements(source).elements[0]).block!;
  expect(portable.columnWidths).toEqual([50,100]);
  expect(portable.rows[0].cells[0].width).toBe(150);
  expect(portable.rows[1].minHeight).toBe(30);
  const out=await exportOcrDocumentDocx(source);
  const content=await xml(out.bytes);
  expect(content).toContain('w:gridSpan');expect(content).toContain('w:trHeight');
  const nested=await buildWriterDocxDocument({assets:createWriterDocxAssetResolver(undefined),blocks:[{type:'table',rows:[{cells:[{children:[portable]}]}]}]});
  expect((await xml(nested.bytes)).match(/<w:tbl[ >]/g)).toHaveLength(2);
 });
 it('G1 uses editable OMML only for verified supported linear equations',async()=>{
  const p=page(0,'unused');p.blocks=[{id:'confirmed',type:'equation',rect,latex:'F = m × a',latexVerified:true},{id:'draft',type:'equation',rect:{...rect,y:60},latex:'x^2',latexVerified:false}];
  const out=await exportOcrDocumentDocx(doc([p]));const content=await xml(out.bytes);
  expect(content.match(/<m:oMath[ >]/g)).toHaveLength(1);expect(content).toContain('F = m × a');expect(content).toContain('x^2');
  expect(out.warnings.join(' ')).toContain('retained as editable source text');
 });
 it('retains figure caption ownership only with measured adjacent source evidence',()=>{
  const p={...page(0,'unused'),viewportTransform:[1,0,0,-1,0,792] as const};
  const figure={id:'figure',type:'figure' as const,rect:{x:20,y:100,width:200,height:80}};
  const caption={id:'caption',type:'caption' as const,text:'Figure 1. Source view',rect:{x:30,y:85,width:100,height:10}};
  expect(associateDocxFigureCaptions(p,[figure,caption],new Set(['figure'])).get('figure')).toEqual(caption);
  const competing={...figure,id:'second',rect:{x:30,y:100,width:100,height:80}};
  expect(associateDocxFigureCaptions(p,[competing,figure,caption],new Set(['figure','second'])).size).toBe(0);
  expect(associateDocxFigureCaptions(p,[figure,{...caption,text:'Table 1. Source data'}],new Set(['figure'])).size).toBe(0);
  expect(associateDocxFigureCaptions(p,[figure,{...caption,rect:{...caption.rect,y:30}}],new Set(['figure'])).size).toBe(0);
 });
 it('G2 cancels a document before publication and permits a new independent export',async()=>{
  const controller=new AbortController(),source=doc([page(0,'First'),page(1,'Second')]);
  const pending=exportOcrDocumentDocx(source,undefined,{signal:controller.signal});
  controller.abort();await expect(pending).rejects.toMatchObject({code:'OPERATION_CANCELLED'});
  expect(await xml((await exportOcrDocumentDocx(source)).bytes)).toContain('Second');
 });
});
