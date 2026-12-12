import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {sourceLeaderProjection} from '../export/sourceLeaderProjection';
import {projectNativeLeaderRuns} from '../nativeOcrTextRuns';
import {inferRunningFurniture} from '../layout/runningFurniture';
import {createOcrDocxReceipt} from '../export/ocrDocxReceipt';
import {exportWriterDocx} from '../../writer-v2/export/writerDocxExporter';
import type {OcrPageResult,OcrDocumentResult,OcrAnyBlock} from '../types';
import type {WriterElementV2} from '../../writer-v2/types';
const page=(i:number,blocks:OcrAnyBlock[]):OcrPageResult=>({pageIndex:i,pageNumber:i+1,status:'success',geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,800],width:600,height:800,blocks});
const leaderPage=()=>{
 const blocks:OcrAnyBlock[]=[0,1,2].map(i=>{const text='Section '+(i+1)+' ........ 00'+(i+7);return {id:'b'+i,type:'paragraph',source:'native-pdf',rect:{x:90,y:700-i*20,width:430,height:10},text,lineIds:['l'+i],nativeTextRuns:[{text}]};});
 return {...page(0,blocks),lines:blocks.map((b,i)=>({id:'l'+i,pageIndex:0,text:b.text!,bbox:b.rect,confidence:100,wordIds:[]}))};
};
const element=(i:number):WriterElementV2=>({id:'e'+i,documentFingerprint:'x',pageIndex:i,type:'richTextBox',rect:{x:10,y:10,width:100,height:20},plainText:'Physical sheet '+i,style:{zIndex:0},createdAt:'2026-12-11T00:00:00Z',updatedAt:'2026-12-11T00:00:00Z',locked:false,hidden:false});
describe('R11 continuation: source review, provenance and layout',()=>{
 it('CF1 distinct physical source lines retain exact leading zero terminal values',()=>{const p=leaderPage();expect([...sourceLeaderProjection(p).values()].map(x=>x.text.split('\t')[1])).toEqual(['007','008','009']);});
 it('CF2 competing line ownership and foreign page cannot establish a leader lane',()=>{const p=leaderPage();expect(sourceLeaderProjection({...p,lines:[...p.lines,p.lines[0]]}).size).toBe(0);p.lines[0].pageIndex=1;expect(sourceLeaderProjection(p).size).toBe(0);});
 it('CF3 source leader preserves exact signed/zero reading typography and rejects inconsistent runs',()=>{const text='Title .... 007',runs=[{text:'Title .... ',fontSizePt:10},{text:'007',fontSizePt:9,bold:true}];const out=projectNativeLeaderRuns(text,runs,5,11,3);expect(out?.map(r=>r.text).join('')).toBe('Title\t007');expect(out?.at(-1)).toEqual(runs[1]);expect(projectNativeLeaderRuns(text,[{text:'wrong'}],5,11,3)).toBeUndefined();});
 it('CF4 repeated headers carry witnessed position and font rather than Writer defaults',()=>{const pages=[0,1,2].map(i=>page(i,[{id:'h'+i,type:'paragraph',source:'native-pdf',text:'Repeated header',rect:{x:161,y:757,width:300,height:11},nativeFontSizePt:11,nativeTextRuns:[{text:'Repeated header',fontFamily:'Arial',bold:true}]}]));expect(inferRunningFurniture(pages).get(pages[0])?.setup.sourceDocxHeader).toMatchObject({top:32,left:161,fontSize:11,fontFamily:'Arial',bold:true});});
 it('CF5 actual OOXML flow boundary attaches to next text without a standalone break',async()=>{const out=await exportWriterDocx({elements:[element(0),element(1)],sourcePageCount:2,sourceFlowBoundaries:true});const xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');expect(xml).toContain('w:pageBreakBefore');expect(xml).not.toContain('w:type="page"');});
 it('GF1 intentional blank source sheet retains structural breaks',async()=>{const out=await exportWriterDocx({elements:[element(0),element(2)],sourcePageCount:3,sourceFlowBoundaries:true});const xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');expect(xml.match(/w:type="page"/g)).toHaveLength(2);});
 it('GF2 receipt describes emitted projection independently of source records',async()=>{const result:OcrDocumentResult={documentFingerprint:'x',createdAt:'2026-12-11T00:00:00Z',engineId:'native',profileId:'native',diagnostics:[],pages:[page(0,[])]};const r=await createOcrDocxReceipt({result,source:{entryPoint:'ocr-download'},partial:false,output:{bytes:new Uint8Array([1]),sourcePageCount:1,fatal:false,warnings:[],diagnostics:[],blockResult:{blocks:[{type:'table'},{type:'image'}]}}});expect(r.projection).toMatchObject({tableCount:1,imageCount:1,logicalPageBreakCount:0});expect(r.pages[0].cellCount).toBe(0);});
});
