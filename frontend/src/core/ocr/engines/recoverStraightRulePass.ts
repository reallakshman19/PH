import type {TesseractRecognizeData,TesseractTextNode,TesseractWorkerLike} from './tesseractJsEngine';
import type {OcrEnginePageInput} from './ocrEngineContract';
import {readStraightTableRules} from '../tables/ocrStraightRuleClient';
import {preservesRecognitionEvidence} from './recognitionPassGeometry';
import {selectBestRecognitionPass,TESSERACT_PSM} from './tesseractPsmStrategy';
import {raceWithAbort,isOperationCancelledError,throwIfAborted} from '@/core/cancellation/operationCancellation';

/** One bounded optional recovery on the same original page geometry. No new
 * recognizer or inferred text. A failed alternate never loses the first reading. */
export async function recoverStraightRulePass(input:{
 page:OcrEnginePageInput;data:TesseractRecognizeData;worker:TesseractWorkerLike;
 signal?:AbortSignal;preserveSpaces:boolean;
 collectWords:(data:TesseractRecognizeData,includePlainTextFallback?:boolean)=>TesseractTextNode[];
 confidence:(words:readonly TesseractTextNode[])=>number;
}):Promise<TesseractRecognizeData>{
 const {page,data,worker,signal,collectWords,confidence}=input;
 if(!page.pixelToPdfTransform||!page.rasterWidth||!page.rasterHeight||!page.imageBytes.length)return data;
 try{
  throwIfAborted(signal,'inspect printed table rules');
  const evidence=await readStraightTableRules(page.imageBytes,{x:0,y:0,width:page.rasterWidth,height:page.rasterHeight},signal??new AbortController().signal,true);
  if(!evidence?.components?.length)return data;
  const rasterRuleEvidence={components:evidence.components,tolerance:evidence.tolerance};
  let chosen=data;
  if(evidence.cleanedImage?.length&&worker.setParameters){
   try{
    await raceWithAbort(worker.setParameters({tessedit_pageseg_mode:TESSERACT_PSM.AUTO,preserve_interword_spaces:input.preserveSpaces?'1':'0'}),signal,'configure rule-only OCR recovery');
    const {data:alternate}=await raceWithAbort(worker.recognize(evidence.cleanedImage,{}, {blocks:true}),signal,'recognize rule-cleaned raster');
    const a=collectWords(data,false),b=collectWords(alternate,false);
    if(b.length>a.length&&preservesRecognitionEvidence(a,b)&&selectBestRecognitionPass({wordsCount:a.length,averageConfidence:confidence(a)},{wordsCount:b.length,averageConfidence:confidence(b)})==='B')chosen=alternate;
   }catch(error){if(isOperationCancelledError(error)||signal?.aborted)throw error;}
  }
  return {...chosen,rasterRuleEvidence};
 }catch(error){if(isOperationCancelledError(error)||signal?.aborted)throw error;return data;}
}
