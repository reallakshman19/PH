import type {OcrDocumentResult,OcrWord,PdfRect} from '../types';
import type {PaddlePagePreviewResult} from './paddlePagePreview';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {invertAffineMatrix} from '../../cad-geometry/matrix';
import {resolveOcrSourcePageIndex} from '../ocrPageSourceIndex';
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
const same=(a:PdfRect,b:PdfRect)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
export function measuredWordReviewCrop(document:OcrDocumentResult|null,documentFingerprint:string,word:OcrWord,margin=0):PdfRect|undefined{
 if(document?.documentFingerprint!==documentFingerprint||!valid(word.bbox))return;
 const pages=document.pages.filter((page,i)=>resolveOcrSourcePageIndex(page,i)===word.pageIndex);
 if(pages.length!==1||pages[0].geometryProvenance!=='pdf-user-space-v2'||word.pageId&&pages[0].pageId!==word.pageId)return;
 const matching=pages[0].words?.filter(w=>w.id===word.id)??[];
 if(matching.length!==1||matching[0].pageIndex!==word.pageIndex||matching[0].pageId!==word.pageId||(pages[0].pageId!==undefined&&matching[0].pageId!==pages[0].pageId)||matching[0].text!==word.text||!same(matching[0].bbox,word.bbox))return;
 if(!Number.isFinite(margin)||margin<=0)return {...word.bbox};
 const page=pages[0],t=page.viewportTransform,inv=t&&invertAffineMatrix([...t]);
 if(!t||!inv||!Number.isFinite(page.width)||!Number.isFinite(page.height)||page.width!<=0||page.height!<=0)return {...word.bbox};
 const b=projectRectWithAffineTransform(word.bbox,t),right=b.x+b.width,bottom=b.y+b.height;
 if(!valid(b)||b.x<0||b.y<0||right>page.width!||bottom>page.height!)return {...word.bbox};
 let x=Math.max(0,b.x-margin),y=Math.max(0,b.y-margin),r=Math.min(page.width!,right+margin),z=Math.min(page.height!,bottom+margin);
 for(const w of page.words??[]){
  if(w===matching[0])continue;
  if(w.pageIndex!==word.pageIndex||w.pageId!==matching[0].pageId||!valid(w.bbox))return {...word.bbox};
  const q=projectRectWithAffineTransform(w.bbox,t),qr=q.x+q.width,qb=q.y+q.height;
  if(q.x>=r||qr<=x||q.y>=z||qb<=y)continue;
  // A neighboring measured word is not part of this crop. A pre-existing
  // overlap cannot be resolved by expanding the selected word.
  if(qr<=b.x)x=Math.max(x,qr);
  else if(q.x>=right)r=Math.min(r,q.x);
  else if(qb<=b.y)y=Math.max(y,qb);
  else if(q.y>=bottom)z=Math.min(z,q.y);
  else return {...word.bbox};
 }
 return projectRectWithAffineTransform({x,y,width:r-x,height:z-y},inv);
}
/** A complete measured alternate may fill the existing edit field, never auto-save. */
export function wordCropAlternative(result:PaddlePagePreviewResult,word:OcrWord,authorizedCrop:PdfRect=word.bbox):string|undefined{
 if(result.status!=='recognized'||result.pageIndex!==word.pageIndex||result.inputScope!=='area'||result.positionedLines?.length!==1||result.lines.length!==1)return;
 const line=result.positionedLines[0],a=word.bbox,b=line.bbox;
 const c=authorizedCrop;
 const contains=(outer:PdfRect,inner:PdfRect)=>inner.x>=outer.x&&inner.y>=outer.y&&inner.x+inner.width<=outer.x+outer.width&&inner.y+inner.height<=outer.y+outer.height;
 if(!valid(a)||!valid(b)||!valid(c)||!contains(c,a)||!contains(c,b))return;
 const cx=b.x+b.width/2,cy=b.y+b.height/2;
 if(cx<a.x||cx>a.x+a.width||cy<a.y||cy>a.y+a.height)return;
 const text=line.text.trim();if(!text||text!==result.lines[0].trim()||text===word.text||/\s/u.test(text))return;
 return text;
}
