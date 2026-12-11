import type {OcrDocumentResult,OcrWord,PdfRect} from '../types';
import type {PaddlePagePreviewResult} from './paddlePagePreview';
import {resolveOcrSourcePageIndex} from '../ocrPageSourceIndex';
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
const same=(a:PdfRect,b:PdfRect)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
export function measuredWordReviewCrop(document:OcrDocumentResult|null,documentFingerprint:string,word:OcrWord):PdfRect|undefined{
 if(document?.documentFingerprint!==documentFingerprint||!valid(word.bbox))return;
 const pages=document.pages.filter((page,i)=>resolveOcrSourcePageIndex(page,i)===word.pageIndex);
 if(pages.length!==1||pages[0].geometryProvenance!=='pdf-user-space-v2'||word.pageId&&pages[0].pageId!==word.pageId)return;
 const matching=pages[0].words?.filter(w=>w.id===word.id)??[];
 if(matching.length!==1||matching[0].text!==word.text||!same(matching[0].bbox,word.bbox))return;
 return {...word.bbox};
}
/** A complete measured alternate may fill the existing edit field, never auto-save. */
export function wordCropAlternative(result:PaddlePagePreviewResult,word:OcrWord):string|undefined{
 if(result.status!=='recognized'||result.pageIndex!==word.pageIndex||result.inputScope!=='area'||result.positionedLines?.length!==1||result.lines.length!==1)return;
 const line=result.positionedLines[0],a=word.bbox,b=line.bbox;
 if(!valid(a)||!valid(b)||b.x<a.x||b.y<a.y||b.x+b.width>a.x+a.width||b.y+b.height>a.y+a.height)return;
 const text=line.text.trim();if(!text||text!==result.lines[0].trim()||text===word.text||/\s/u.test(text))return;
 return text;
}
