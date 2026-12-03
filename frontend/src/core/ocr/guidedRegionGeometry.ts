import type { PdfNativeTextItem } from './ocrPdfSourceBridge';
import { projectRectWithAffineTransform, viewportSelectionToPdfRect, type OcrPdfViewport } from './ocrViewportGeometry';
import type { OcrAffineTransform, OcrPageResult, OcrWord, PdfRect } from './types';

export function containsRegionRect(scope:PdfRect, rect:PdfRect) {
  return [rect.x,rect.y,rect.width,rect.height].every(Number.isFinite)
    && rect.width>0 && rect.height>0 && rect.x>=scope.x-1e-6 && rect.y>=scope.y-1e-6
    && rect.x+rect.width<=scope.x+scope.width+1e-6 && rect.y+rect.height<=scope.y+scope.height+1e-6;
}

export function guidedCropBounds(view:OcrPdfViewport, rect:PdfRect) {
  if (!containsRegionRect({x:0,y:0,width:view.width,height:view.height},rect)) {
    throw new Error('The OCR rectangle is outside this PDF page.');
  }
  return viewportSelectionToPdfRect(view,rect);
}

/** Do not split a native text item crossing the boundary using inferred glyph widths. */
export function isContainedNativeItem(item:PdfNativeTextItem, scope:PdfRect) {
  const t=item.transform;
  if (!item.str?.trim() || !t || t.length<6 || !t.every(Number.isFinite)
    || typeof item.width!=='number' || !Number.isFinite(item.width) || item.width<=0) return false;
  const [a,b,c,d,x,y]=t;
  const u=Math.hypot(a,b), v=Math.hypot(c,d);
  if (u<=0||v<=0) return false;
  const box=projectRectWithAffineTransform({x:0,y:0,width:item.width,height:v},[a/u,b/u,c/v,d/v,x,y]);
  return containsRegionRect(scope,box);
}

/** Build preview lines from accepted words only, never from a preassembled out-of-crop block. */
export function scopedOcrWords(page:OcrPageResult, bounds:PdfRect) {
  const words=(page.words??[]).filter(word=>containsRegionRect(bounds,word.bbox));
  return {...page, words, lines:[], blocks:[]};
}

export function nativeTextInTableCell(words:readonly OcrWord[], pixelBounds:PdfRect, pixelToPdf:OcrAffineTransform) {
  const scope=projectRectWithAffineTransform(pixelBounds,pixelToPdf);
  return words.filter(word=>containsRegionRect(scope,word.bbox)).map(word=>word.text).join(' ');
}

export function requiresRegionWordReview(word:Pick<OcrWord,'text'|'confidence'|'source'>) {
  return word.source!=='native-pdf' && (word.confidence<0.8
    || /\d|^(?:(?:mm|cm|m|km|N|kN|Pa|kPa|MPa|bar|psi|g|kg|s|ms|h|Hz|rpm|°C|°F)(?:[²³]|\/[a-zA-Z]+)?|%|°)$/iu.test(word.text));
}
