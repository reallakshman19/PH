import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {createOcrTableReviewModel,updateOcrTableReviewCellText} from '../ocrTableReviewModel';
import {collectTableReviewCorrections,mergeTableReviewCorrections} from '../ocrTableReviewCorrections';
import {applyOcrCorrectionsToDocument} from '../ocrCorrections';
import {createOcrProjectPayload,writeOcrProjectPayloadToZip,readOcrProjectPayloadFromZip} from '../ocrProjectCodec';
import type {OcrDocumentResult,OcrTableBlock} from '../types';

const bbox={x:20,y:30,width:80,height:20},time='2026-12-11T00:00:00Z';
const fixture=()=>{
 const block:OcrTableBlock={id:'t',type:'table',pageIndex:0,pageId:'page-A',rect:bbox,rows:[{id:'r',cells:[{id:'cell',text:'',bbox,confidence:1}]}]};
 const raw:OcrDocumentResult={documentFingerprint:'source',createdAt:time,engineId:'tesseract-js',profileId:'default',diagnostics:[],pages:[{pageIndex:0,pageNumber:1,pageId:'page-A',status:'success',blocks:[block]}]};
 const model=createOcrTableReviewModel(block,{useFirstRowAsHeader:false});
 const changed=updateOcrTableReviewCellText(model,{rowIndex:0,columnIndex:0,text:'-001.50'});
 return {block,raw,model,changed};
};
describe('R11 A5 — correction ownership and reversible reading controls',()=>{
 it('CF1 manual correction preserves signed reading and original immutable source',()=>{const {raw,block,changed}=fixture(),before=JSON.stringify(raw),r=collectTableReviewCorrections(raw,block,changed,[],time);expect(r.corrections).toHaveLength(1);const out=applyOcrCorrectionsToDocument(raw,r.corrections);expect((out.pages[0].blocks[0] as OcrTableBlock).rows[0].cells[0].text).toBe('-001.50');expect(JSON.stringify(raw)).toBe(before);});
 it('CF2 stale page identity and stale model index cannot commit a reading',()=>{const {raw,block,changed}=fixture();expect(collectTableReviewCorrections(raw,{...block,pageId:'page-B'},changed,[],time).corrections).toHaveLength(0);expect(collectTableReviewCorrections(raw,block,{...changed,pageIndex:1},[],time).corrections).toHaveLength(0);});
 it('CF3 stale source edit snapshot cannot overwrite a newer displayed reading',()=>{const {raw,block,changed}=fixture();const view={...block,rows:[{...block.rows[0],cells:[{...block.rows[0].cells[0],text:'new'}]}]};expect(collectTableReviewCorrections(raw,view,changed,[],time).corrections).toHaveLength(0);});
 it('CF4 duplicate editable claims cannot create conflicting source corrections',()=>{const {raw,block,changed}=fixture();changed.rows.push({...changed.rows[0],cells:[{...changed.rows[0].cells[0],text:'other'}]});expect(collectTableReviewCorrections(raw,block,changed,[],time).corrections).toHaveLength(0);});
 it('CF5 original edit creation identity survives subsequent manual changes',()=>{const {raw,block,changed}=fixture();const first=collectTableReviewCorrections(raw,block,changed,[],time).corrections;const view=applyOcrCorrectionsToDocument(raw,first).pages[0].blocks[0] as OcrTableBlock;const model=updateOcrTableReviewCellText(createOcrTableReviewModel(view,{useFirstRowAsHeader:false}),{rowIndex:0,columnIndex:0,text:'002'});const second=collectTableReviewCorrections(raw,view,model,first,'2026-12-11T00:01:00Z').corrections;expect(second[0].createdAt).toBe(time);expect(mergeTableReviewCorrections(first,second)).toHaveLength(1);});
 it('GF1 no explicit edit preserves a genuine blank',()=>{const {raw,block,model}=fixture();expect(collectTableReviewCorrections(raw,block,model,[],time).corrections).toHaveLength(0);});
 it('GF2 serialize source and correction together then remove correction to restore blank',async()=>{const {raw,block,changed}=fixture(),corrections=collectTableReviewCorrections(raw,block,changed,[],time).corrections;const zip=new JSZip();await writeOcrProjectPayloadToZip(zip,createOcrProjectPayload({documentFingerprint:raw.documentFingerprint,result:raw,corrections}));const restored=await readOcrProjectPayloadFromZip(await JSZip.loadAsync(await zip.generateAsync({type:'uint8array'})),raw.documentFingerprint);expect(restored?.corrections).toEqual(corrections);expect(applyOcrCorrectionsToDocument(restored!.result!,[]).pages[0].blocks[0]).toEqual(raw.pages[0].blocks[0]);});
});
