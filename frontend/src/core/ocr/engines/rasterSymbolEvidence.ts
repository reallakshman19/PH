import type {OcrAffineTransform,OcrWord,PdfRect} from '../types';
import {cloneOcrAffineTransform,projectRectWithAffineTransform} from '../ocrViewportGeometry';

type PixelBox={x0?:number;y0?:number;x1?:number;y1?:number};
type SymbolNode={text?:string;confidence?:number;bbox?:PixelBox};
export interface RasterSymbolObservation {
 /** Literal emitted by the recognizer; never inferred from neighboring text. */
 text:string;
 pixelBox:PdfRect;
 /** Physical source envelope after a measured nonlinear scan correction. */
 sourcePdfBox?:PdfRect;
 confidence?:number;
}
export interface RasterWordEvidence {
 engine:'tesseract-js';
 /** Immutable recognized word at acquisition, distinct from corrected text. */
 originalText:string;
 pixelToPdf:OcrAffineTransform;
 symbols:RasterSymbolObservation[];
}
export interface RasterLineBaseline {
 /** Recognizer estimate, not a native PDF text baseline. */
 kind:'ocr-estimate';
 origin:[number,number];
 axis:[number,number];
}
function transformOf(value:unknown){
 const t=cloneOcrAffineTransform(value);
 return t&&Number.isFinite(t[0]*t[3]-t[1]*t[2])&&t[0]*t[3]-t[1]*t[2]!==0?t:undefined;
}
function boxOf(box:PixelBox|undefined):PdfRect|undefined{
 const {x0,y0,x1,y1}=box??{};
 if(typeof x0!=='number'||typeof y0!=='number'||typeof x1!=='number'||typeof y1!=='number'||![x0,y0,x1,y1].every(Number.isFinite)||x0<0||y0<0||x1<=x0||y1<=y0)return;
 return {x:x0,y:y0,width:x1-x0,height:y1-y0};
}
/** Capture only actually positioned symbols, without inventing boxes for
 * missing characters or substituting the dictionary-normalized word. */
export function captureRasterWordEvidence(originalText:string,nodes:readonly SymbolNode[]|undefined,pixelToPdf:unknown):RasterWordEvidence|undefined{
 const transform=transformOf(pixelToPdf);
 if(!transform||!originalText||!nodes?.length)return;
 const symbols=nodes.flatMap(node=>{
  const pixelBox=boxOf(node.bbox);
  if(!pixelBox||typeof node.text!=='string'||!node.text)return [];
  const confidence=node.confidence;
  return [{text:node.text,pixelBox,...(typeof confidence==='number'&&Number.isFinite(confidence)&&confidence>=0&&confidence<=100?{confidence:confidence/100}:{})}];
 });
 return symbols.length?{engine:'tesseract-js',originalText,pixelToPdf:transform,symbols}:undefined;
}
/** Clone archive or live evidence without sharing nested references.
 * Malformed optional evidence is ignored; recognized word remains editable. */
export function cloneRasterWordEvidence(value:unknown):RasterWordEvidence|undefined{
 if(!value||typeof value!=='object')return;
 const v=value as RasterWordEvidence,t=transformOf(v.pixelToPdf);
 if(v.engine!=='tesseract-js'||typeof v.originalText!=='string'||!v.originalText||!t||!Array.isArray(v.symbols)||!v.symbols.length)return;
 const symbols:RasterSymbolObservation[]=[];
 for(const s of v.symbols){
  const r=s?.pixelBox;
  if(!r||typeof s.text!=='string'||!s.text||![r.x,r.y,r.width,r.height].every(Number.isFinite)||r.x<0||r.y<0||r.width<=0||r.height<=0)return;
  if(s.confidence!==undefined&&(!Number.isFinite(s.confidence)||s.confidence<0||s.confidence>1))return;
  const p=s.sourcePdfBox;
  if(p&&(![p.x,p.y,p.width,p.height].every(Number.isFinite)||p.width<=0||p.height<=0))return;
  symbols.push({text:s.text,pixelBox:{...r},...(p?{sourcePdfBox:{...p}}:{}),...(s.confidence===undefined?{}:{confidence:s.confidence})});
 }
 return {engine:v.engine,originalText:v.originalText,pixelToPdf:t,symbols};
}
/** Current semantic evidence only when the complete literal agrees with the
 * actual word. Historical/corrected or partial observations remain stored
 * but cannot silently promote a new mathematical reading. */
export function currentRasterSymbols(word:OcrWord){
 if(word.source==='native-pdf')return;
 const e=word.rasterEvidence;
 if(!e||e.originalText.normalize('NFC')!==word.text.normalize('NFC')||e.symbols.map(s=>s.text).join('').normalize('NFC')!==word.text.normalize('NFC'))return;
 return e.symbols.map(s=>({...s,pdfBox:s.sourcePdfBox?{...s.sourcePdfBox}:projectRectWithAffineTransform(s.pixelBox,e.pixelToPdf)}));
}
export function captureRasterLineBaseline(value:PixelBox|undefined,pixelToPdf:unknown):RasterLineBaseline|undefined{
 const t=transformOf(pixelToPdf),{x0,y0,x1,y1}=value??{};
 if(!t||typeof x0!=='number'||typeof y0!=='number'||typeof x1!=='number'||typeof y1!=='number'||![x0,y0,x1,y1].every(Number.isFinite))return;
 const [a,b,c,d,e,f]=t;
 const axis:[number,number]=[a*(x1-x0)+c*(y1-y0),b*(x1-x0)+d*(y1-y0)];
 const length=Math.hypot(...axis);
 if(!Number.isFinite(length)||length===0)return;
 return {kind:'ocr-estimate',origin:[a*x0+c*y0+e,b*x0+d*y0+f],axis:[axis[0]/length,axis[1]/length]};
}
export function cloneRasterLineBaseline(value:unknown):RasterLineBaseline|undefined{
 if(!value||typeof value!=='object')return;
 const v=value as RasterLineBaseline;
 const pair=(p:unknown):p is [number,number]=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite);
 if(v.kind!=='ocr-estimate'||!pair(v.origin)||!pair(v.axis)||Math.hypot(...v.axis)===0)return;
 return {kind:v.kind,origin:[...v.origin],axis:[...v.axis]};
}
