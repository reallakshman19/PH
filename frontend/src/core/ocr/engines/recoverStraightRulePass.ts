import type {TesseractRecognizeData,TesseractTextNode,TesseractWorkerLike} from './tesseractJsEngine';
import type {OcrEnginePageInput} from './ocrEngineContract';
import {readStraightTableRules} from '../tables/ocrStraightRuleClient';
import {recoverNormalizedCells} from './recoverNormalizedCells';
import type {NumericCellAlternative} from './normalizedCellEvidence';
import {selectUnreadCell} from './selectUnreadCell';
import {missingInkCells,sparseTableRegion,appendSparseCellReadings} from './sparseCellRecovery';
import {chooseRuleRecoveryReading} from './recognitionPassGeometry';
import {TESSERACT_PSM} from './tesseractPsmStrategy';
import {raceWithAbort,throwIfAborted} from '@/core/cancellation/operationCancellation';

/** One bounded optional recovery on the same original page geometry. No new
 * recognizer or inferred text. A failed alternate never loses the first reading. */
export async function recoverStraightRulePass(input:{
 page:OcrEnginePageInput;data:TesseractRecognizeData;worker:TesseractWorkerLike;
 signal?:AbortSignal;preserveSpaces:boolean;allowRecognitionRetry?:boolean;
 collectWords:(data:TesseractRecognizeData,includePlainTextFallback?:boolean)=>TesseractTextNode[];
 confidence:(words:readonly TesseractTextNode[])=>number;
}):Promise<TesseractRecognizeData>{
 const {page,data,worker,signal,collectWords,confidence}=input;
 if(!page.pixelToPdfTransform||!page.rasterWidth||!page.rasterHeight||!page.imageBytes.length)return data;
 try{
  throwIfAborted(signal,'inspect printed table rules');
  const evidence=await readStraightTableRules(page.imageBytes,{x:0,y:0,width:page.rasterWidth,height:page.rasterHeight},signal??new AbortController().signal,true);
  if(!evidence?.components?.length)return data;
  const rasterRuleEvidence={components:evidence.components,tolerance:evidence.tolerance,cellInk:evidence.cellInk};
  let chosen=data;
  const missing=missingInkCells(evidence.cellInk??[],collectWords(data,false));
  const rectangle=sparseTableRegion(missing,evidence.components.map(c=>c.region));
  if(input.allowRecognitionRetry!==false&&rectangle&&worker.setParameters){
   try{
    await raceWithAbort(worker.setParameters({tessedit_pageseg_mode:TESSERACT_PSM.SPARSE_TEXT,preserve_interword_spaces:input.preserveSpaces?'1':'0'}),signal,'configure sparse table recovery');
    const {data:alternate}=await raceWithAbort(worker.recognize(page.imageBytes,{rectangle},{blocks:true}),signal,'recognize unread printed cells');
    chosen=appendSparseCellReadings(data,collectWords(alternate,false),missing,confidence);
   }catch(error){if(signal?.aborted)throw error;}
  }else if(input.allowRecognitionRetry!==false&&evidence.cleanedImage?.length&&worker.setParameters){
   try{
    await raceWithAbort(worker.setParameters({tessedit_pageseg_mode:TESSERACT_PSM.AUTO,preserve_interword_spaces:input.preserveSpaces?'1':'0'}),signal,'configure rule-only OCR recovery');
    const {data:alternate}=await raceWithAbort(worker.recognize(evidence.cleanedImage,{}, {blocks:true}),signal,'recognize rule-cleaned raster');
    const a=collectWords(data,false),b=collectWords(alternate,false);
    if(chooseRuleRecoveryReading(a,b,confidence(a),confidence(b)))chosen=alternate;
   }catch(error){if(signal?.aborted)throw error;}
  }
  // The existing optional multi-pass profile can recover one isolated,
  // visible unread cell left behind by the sparse regional pass. No blanket
  // per-cell OCR, no forced alphabet, and never overwrite a primary reading.
  if(input.allowRecognitionRetry!==false&&worker.setParameters){
   const remaining=missingInkCells(evidence.cellInk??[],collectWords(chosen,false));
   const target=selectUnreadCell(remaining,evidence.tolerance,page.rasterWidth,page.rasterHeight);
   if(target)try{
    await raceWithAbort(worker.setParameters({tessedit_pageseg_mode:TESSERACT_PSM.SINGLE_LINE,preserve_interword_spaces:input.preserveSpaces?'1':'0'}),signal,'configure unread cell recovery');
    const {data:alternate}=await raceWithAbort(worker.recognize(page.imageBytes,{rectangle:target.rectangle},{blocks:true}),signal,'recognize isolated unread cell');
    chosen=appendSparseCellReadings(chosen,collectWords(alternate,false),[target.cell],confidence);
   }catch(error){if(signal?.aborted)throw error;}
  }
  let numericCellAlternatives:NumericCellAlternative[]=[];
  if(input.allowRecognitionRetry!==false&&worker.setParameters){
   const normalized=await recoverNormalizedCells({...input,data:chosen,evidence:rasterRuleEvidence});
   chosen=normalized.data;numericCellAlternatives=normalized.alternatives;
  }
  return {...chosen,rasterRuleEvidence:{...rasterRuleEvidence,numericCellAlternatives}};
 }catch(error){if(signal?.aborted)throw error;return data;}
}
