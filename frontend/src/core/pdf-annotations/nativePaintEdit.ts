import type { PdfAnnotation } from '@/core/annotations/types';
import { readAppearanceOpacity, readStrokeWidth } from '@/core/annotations/readers';
import { nativeHexColor, transformNativeAppearance, type NativePaintChanges } from './nativeAppearanceTransform';
import { wrapImportedStampOpacity } from './nativeStampOpacity';
import { readStroke } from './nativeAnnotationAppearanceStyle';

type Lib=typeof import('pdf-lib');
type PDFDocument=import('pdf-lib').PDFDocument;
type PDFDict=import('pdf-lib').PDFDict;
export const NATIVE_PAINT_FIELDS = ['backgroundColor','borderColor','borderWidth','borderStyle','opacity'] as const;
const drawingTypes = new Set(['shape-rect','shape-ellipse','shape-polygon','shape-cloud','line','arrow','ink','highlight','underline','strikeout','squiggly']);
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export function nativePaintChanges(source:PdfAnnotation,target:PdfAnnotation,dict:PDFDict,lib:Lib):NativePaintChanges {
  if(source.type!==target.type || (!drawingTypes.has(target.type) && target.type!=='stamp'))throw Error('Unsupported native paint role');
  const changes:NativePaintChanges={};
  for(const [field,role] of [['borderColor','stroke'],['backgroundColor','fill']] as const){
    if(same(source.data[field],target.data[field]))continue;
    if(target.type==='stamp')throw Error('Stamp artwork colour is not a uniform paint role');
    const before=nativeHexColor(source.data[field]),after=nativeHexColor(target.data[field]);
    if(!before||!after)throw Error('Non-solid colour cannot be transformed');
    changes[role]={before,after};
  }
  if(!same(source.data.borderWidth,target.data.borderWidth)){
    if(target.type==='stamp')throw Error('Stamp width is not a uniform paint role');
    const before=readStrokeWidth(source),after=readStrokeWidth(target);
    if(!(after>0&&Number.isFinite(after)))throw Error('Zero-width PDF stroke would become a hairline');
    changes.width={before,after};
  }
  if(!same(source.data.opacity,target.data.opacity)){
    const before=readAppearanceOpacity(source),after=readAppearanceOpacity(target);
    if(!Number.isFinite(after)||after<0||after>1)throw Error('Invalid native opacity');
    changes.opacity={before,after};
  }
  if(!same(source.data.borderStyle,target.data.borderStyle)){
    if(target.type==='stamp')throw Error('Stamp dash is not a uniform paint role');
    const pattern=(style:unknown)=>style==='solid'?[]:style==='dashed'?[3,2]:style==='dotted'?[1,1]:undefined;
    const after=pattern(target.data.borderStyle??'solid');
    if(!after)throw Error('Unsupported native dash mapping');
    changes.dash={before:readStroke(dict,lib).dash,after};
  }
  return changes;
}

/** The input dictionary is never modified. Suitable for copies and temporary
 * native preview documents; the writer uses the same transformation program. */
export function editedNativePaintDictionary(doc:PDFDocument,dict:PDFDict,source:PdfAnnotation,target:PdfAnnotation,lib:Lib):PDFDict {
  const key=lib.PDFName.of;
  const changes=nativePaintChanges(source,target,dict,lib);
  if(!Object.keys(changes).length)throw Error('No native paint change');
  // Generated appearance provenance belongs to the original, not an
  // externally changed or cloned graph. Existing specialized paths handle
  // these objects, and a rotated stamp uses its separately preserved base.
  if(['PDFHubGeneratedMarkupAPFingerprint','PDFHubGeneratedBoxAPFingerprint','PDFHubBaseAP'].some(k=>dict.has(key(k))))throw Error('Native generated/rotated appearance requires its specialized path');
  const result=dict.clone();
  if (target.type==='stamp' && changes.opacity && Object.keys(changes).length===1) {
    try { result.set(key('AP'),wrapImportedStampOpacity(doc,dict,changes.opacity.before,changes.opacity.after,lib)); }
    catch { result.set(key('AP'),transformNativeAppearance(doc,dict,changes,lib).appearance); }
  } else result.set(key('AP'),transformNativeAppearance(doc,dict,changes,lib).appearance);
  if(changes.stroke)result.set(key('C'),doc.context.obj([...changes.stroke.after]));
  if(changes.fill)result.set(key(target.type==='highlight'?'C':'IC'),doc.context.obj([...changes.fill.after]));
  if(changes.opacity)result.set(key('CA'),lib.PDFNumber.of(changes.opacity.after));
  if(changes.width||changes.dash){
    const original=readStroke(dict,lib);
    const width=changes.width?.after??original.width,dash=changes.dash?.after??original.dash;
    const border=result.lookupMaybe(key('BS'),lib.PDFDict)?.clone()??doc.context.obj({}) as PDFDict;
    border.set(key('W'),lib.PDFNumber.of(width));
    border.set(key('S'),key(dash.length?'D':'S'));
    if(dash.length)border.set(key('D'),doc.context.obj([...dash]));
    else border.delete(key('D'));
    result.set(key('BS'),border);
    const oldBorder=dict.lookupMaybe(key('Border'),lib.PDFArray);
    if(oldBorder){
      const replacement=doc.context.obj([oldBorder.get(0)??lib.PDFNumber.of(0),oldBorder.get(1)??lib.PDFNumber.of(0),width,...(dash.length?[[...dash]]:[])]);
      result.set(key('Border'),replacement);
    }
  }
  return result;
}
