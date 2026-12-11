import {describe,it,expect} from 'vitest';
import {reviewedReadingCorrection} from './reviewReadingCorrection';
import {applyOcrCorrectionsToDocument} from '../ocrCorrections';
import type {OcrDocumentResult,OcrWord,OcrTableBlock} from '../types';
const bbox={x:20,y:30,width:60,height:12};
const word:OcrWord={id:'word',pageIndex:0,text:'+12.50',normalizedText:'+12.50',confidence:1,bbox,lineId:'line',blockId:'block'};
const raw:OcrDocumentResult={documentFingerprint:'source',createdAt:'2026-12-11',engineId:'tesseract-js',profileId:'clean-scan',diagnostics:[],
 pages:[{pageIndex:0,pageNumber:1,status:'success',geometryProvenance:'pdf-user-space-v2',width:600,height:800,words:[word],
 lines:[{id:'line',pageIndex:0,text:word.text,bbox,confidence:1,wordIds:[word.id],blockId:'block'}],
 blocks:[{id:'block',type:'paragraph',rect:bbox,text:word.text,lineIds:['line'],wordIds:[word.id]}]}]};
const pair={primary:{id:'line',text:'+12.50',bbox},alternate:{id:'raster',text:'−12.50',bbox},agrees:false};
const input={raw,current:raw,documentFingerprint:'source',pageIndex:0,pair,corrections:[],id:'review-1'};
describe('source review to actual shared correction ledger',()=>{
 it('CF: corrects one uniquely owned word, line and editable block; immutable source survives',()=>{
  const before=JSON.stringify(raw),correction=reviewedReadingCorrection(input)!;
  expect(correction).toMatchObject({targetType:'word',targetId:'word',originalText:'+12.50',correctedText:'−12.50'});
  const result=applyOcrCorrectionsToDocument(raw,[correction]);
  expect(result.pages[0].words?.[0].text).toBe('−12.50');
  expect(result.pages[0].lines?.[0].text).toBe('−12.50');
  expect(result.pages[0].blocks[0].text).toBe('−12.50');
  expect(JSON.stringify(raw)).toBe(before);
 });
 it('CF: rejects stale text, displaced box, foreign source and competing block ownership',()=>{
  expect(reviewedReadingCorrection({...input,pair:{...pair,primary:{...pair.primary,text:'other'}}})).toBeUndefined();
  expect(reviewedReadingCorrection({...input,pair:{...pair,primary:{...pair.primary,bbox:{...bbox,x:21}}}})).toBeUndefined();
  expect(reviewedReadingCorrection({...input,documentFingerprint:'other'})).toBeUndefined();
  const bad={...raw,pages:[{...raw.pages[0],blocks:[raw.pages[0].blocks[0],{...raw.pages[0].blocks[0],id:'other'}]}]};
  expect(reviewedReadingCorrection({...input,raw:bad,current:bad})).toBeUndefined();
 });
 it('GF: existing block correction is never overwritten by a line suggestion',()=>{
  const prior={...reviewedReadingCorrection(input)!,targetType:'block' as const,targetId:'block'};
  expect(reviewedReadingCorrection({...input,corrections:[prior]})).toBeUndefined();
 });
});

it('CF: explicitly reviewed full-cell reading updates only its measured editable cell',()=>{
 const table:OcrTableBlock={id:'block',type:'table',rect:bbox,lineIds:['line'],wordIds:[word.id],rows:[{id:'r',cells:[{id:'cell',bbox,text:word.text,confidence:1,wordIds:[word.id]}]}]};
 const source={...raw,pages:[{...raw.pages[0],blocks:[table]}]};
 const correction=reviewedReadingCorrection({...input,raw:source,current:source})!;
 expect(correction).toMatchObject({targetType:'tableCell',targetId:'cell',originalText:'+12.50',correctedText:'−12.50'});
 const derived=applyOcrCorrectionsToDocument(source,[correction]);
 expect((derived.pages[0].blocks[0] as OcrTableBlock).rows[0].cells[0].text).toBe('−12.50');
 expect(table.rows[0].cells[0].text).toBe('+12.50');
 const ambiguous={...source,pages:[{...source.pages[0],blocks:[{...table,rows:[{id:'r',cells:[table.rows[0].cells[0],{...table.rows[0].cells[0],id:'other'}]}]}]}]};
 expect(reviewedReadingCorrection({...input,raw:ambiguous,current:ambiguous})).toBeUndefined();
});

it('GF: cell word ownership alone supports review if the detector did not assign lineIds',()=>{
 const table:OcrTableBlock={id:'block',type:'table',rect:bbox,wordIds:[word.id],rows:[{id:'r',cells:[{id:'cell',bbox,text:word.text,confidence:1,wordIds:[word.id]}]}]};
 const source={...raw,pages:[{...raw.pages[0],blocks:[table]}]};
 expect(reviewedReadingCorrection({...input,raw:source,current:source})).toMatchObject({targetType:'tableCell',targetId:'cell'});
});
