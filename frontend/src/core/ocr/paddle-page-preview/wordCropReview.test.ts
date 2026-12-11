import {describe,it,expect} from 'vitest';
import {measuredWordReviewCrop,wordCropAlternative} from './wordCropReview';
import {collectEngineeringLiteralReviews,collectMeasuredScriptReviews} from '../ocrConfidence';
import type {OcrWord,OcrDocumentResult} from '../types';
import type {PaddlePagePreviewResult} from './paddlePagePreview';
const bbox={x:20,y:30,width:30,height:10};
const word:OcrWord={id:'word',pageIndex:0,text:'H20',normalizedText:'h20',confidence:.99,bbox,engineeringScriptAlternative:{originalText:'H20',text:'H₂0',raised:[],lowered:[1]}};
const doc:OcrDocumentResult={documentFingerprint:'source',createdAt:'',engineId:'tesseract-js',profileId:'default',diagnostics:[],pages:[{pageIndex:0,pageNumber:1,status:'success',geometryProvenance:'pdf-user-space-v2',words:[word],blocks:[]}]};
const result:PaddlePagePreviewResult={pageIndex:0,rasterWidth:125,rasterHeight:42,inputScope:'area',status:'recognized',lines:['H₂O'],positionedLines:[{id:'alt',text:'H₂O',bbox}]};
describe('measured character review',()=>{
 it('CF: exposes high-confidence script proposal and source-owned exact word crop',()=>{expect(collectMeasuredScriptReviews(doc)[0].word).toBe(word);expect(measuredWordReviewCrop(doc,'source',word)).toEqual(bbox);expect(wordCropAlternative(result,word)).toBe('H₂O');expect(word.text).toBe('H20');});
 it('CF: rejects wrong page, stale word and competing owners',()=>{expect(measuredWordReviewCrop(doc,'other',word)).toBeUndefined();expect(measuredWordReviewCrop(doc,'source',{...word,text:'different'})).toBeUndefined();expect(measuredWordReviewCrop({...doc,pages:[...doc.pages,...doc.pages]},'source',word)).toBeUndefined();expect(wordCropAlternative({...result,pageIndex:1},word)).toBeUndefined();});
 it('GF: partial, unlocated, multi-line and outside-crop readings remain review-only',()=>{expect(wordCropAlternative({...result,status:'partial'},word)).toBeUndefined();expect(wordCropAlternative({...result,positionedLines:[]},word)).toBeUndefined();expect(wordCropAlternative({...result,lines:['H₂O','other']},word)).toBeUndefined();expect(wordCropAlternative({...result,positionedLines:[{...result.positionedLines![0],bbox:{...bbox,x:19}}]},word)).toBeUndefined();});
});

it('CF: high-confidence literal warnings are actionable only on their unchanged physical word',()=>{
 const raw={...doc,pages:[{...doc.pages[0],diagnostics:[{level:'warning' as const,code:'OCR_ENGINEERING_LITERAL_REVIEW' as const,pageIndex:0,targetId:word.id,message:'Inspect engineering glyph'}]}]};
 expect(collectEngineeringLiteralReviews(raw,raw)[0]).toMatchObject({word,reviewReason:'Inspect engineering glyph'});
 expect(collectEngineeringLiteralReviews({...raw,pages:[{...raw.pages[0],words:[{...word,text:'H₂O'}]}]},raw)).toEqual([]);
 expect(collectEngineeringLiteralReviews({...raw,pages:[...raw.pages,...raw.pages]},raw)).toEqual([]);
 expect(collectEngineeringLiteralReviews({...raw,documentFingerprint:'other'},raw)).toEqual([]);
});
