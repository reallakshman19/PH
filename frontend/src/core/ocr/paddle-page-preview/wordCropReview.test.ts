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

it('CF: requested margin respects neighbors and page bounds, with an explicit owned proposal',()=>{
 const neighbor={...word,id:'other',bbox:{x:52,y:30,width:12,height:10}};
 const d:OcrDocumentResult={...doc,pages:[{...doc.pages[0],width:100,height:100,viewportTransform:[1,0,0,-1,0,100],words:[word,neighbor]}]};
 const crop=measuredWordReviewCrop(d,'source',word,4)!;
 expect(crop).toEqual({x:16,y:26,width:36,height:18});
 expect(wordCropAlternative({...result,positionedLines:[{...result.positionedLines![0],bbox:{x:19,y:29,width:32,height:12}}]},word,crop)).toBe('H₂O');
 expect(wordCropAlternative({...result,positionedLines:[{...result.positionedLines![0],bbox:{x:50,y:30,width:2,height:10}}]},word,crop)).toBeUndefined();
});
it('GF: overlapping owners, unknown viewport and zero requested margin do not expand',()=>{
 const overlap={...word,id:'overlap'};
 const d:OcrDocumentResult={...doc,pages:[{...doc.pages[0],width:100,height:100,viewportTransform:[1,0,0,-1,0,100],words:[word,overlap]}]};
 expect(measuredWordReviewCrop(d,'source',word,4)).toEqual(bbox);
 expect(measuredWordReviewCrop(doc,'source',word,4)).toEqual(bbox);
 expect(measuredWordReviewCrop(d,'source',word,0)).toEqual(bbox);
});


describe('physical word review ownership',()=>{
 it('CF: foreign physical page word cannot authorize a crop',()=>{expect(measuredWordReviewCrop({...doc,pages:[{...doc.pages[0],words:[{...word,pageIndex:1}]}]},'source',word)).toBeUndefined();});
 it('CF: conflicting persisted word page identity cannot authorize a crop',()=>{const physical={...doc,pages:[{...doc.pages[0],pageId:'physical-a' as NonNullable<OcrWord['pageId']>,words:[{...word,pageId:'physical-b' as NonNullable<OcrWord['pageId']>}]}]};expect(measuredWordReviewCrop(physical,'source',{...word,pageId:physical.pages[0].pageId})).toBeUndefined();});
 it('CF: duplicate source word identities cannot authorize a crop',()=>{expect(measuredWordReviewCrop({...doc,pages:[{...doc.pages[0],words:[word,word]}]},'source',word)).toBeUndefined();});
 it('GF: uniquely owned legacy page without persistent ID retains original exact crop',()=>{expect(measuredWordReviewCrop(doc,'source',word)).toEqual(bbox);});
 it('GF: foreign neighbor does not expand otherwise valid crop',()=>{const d:OcrDocumentResult={...doc,pages:[{...doc.pages[0],width:100,height:100,viewportTransform:[1,0,0,-1,0,100],words:[word,{...word,id:'foreign',pageIndex:1,bbox:{x:80,y:30,width:10,height:10}}]}]};expect(measuredWordReviewCrop(d,'source',word,4)).toEqual(bbox);});
});
