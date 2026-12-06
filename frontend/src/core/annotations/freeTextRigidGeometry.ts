import type {AnnotationData,PdfAnnotation,Point2D,Rect} from './types';

const near=(a:number,b:number)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=1e-5;
const quarter=(angle:number)=>Number.isFinite(angle)&&Number.isInteger(angle/90);
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

/** The editable FreeText model stores unrotated leader points. Both the
 * renderer and PDF writer apply data.rotation about the body center. */
export function translateFreeTextBaseGeometry(data:AnnotationData,dx:number,dy:number):AnnotationData{
  const translate=(p:Point2D):Point2D=>({x:p.x+dx,y:p.y+dy});
  return {...data,...(data.anchor?{anchor:translate(data.anchor)}:{}),...(data.knee?{knee:translate(data.knee)}:{}),
    ...(data.leaders?{leaders:data.leaders.map(l=>({...l,anchor:translate(l.anchor),...(l.knee?{knee:translate(l.knee)}:{})}))}:{})};
}

/** Identify a purely rigid update, not a new appearance/style or individual
 * leader edit. The PDF writer separately verifies the actual source AP. */
export function isNativeFreeTextRigidTransform(source:PdfAnnotation,rect:Rect,data:AnnotationData):boolean{
  const original=source.data;
  if(!['textbox','callout'].includes(source.type)||!original.nativeAppearanceImported
    ||original.nativeFreeTextSourceRotation===undefined||original.nativeIdentityAmbiguous||original.nativeCopySource?.requiresSource
    ||data.nativeCopySource?.requiresSource||!original.nativeSourceRef||data.nativeSourceRef!==original.nativeSourceRef
    ||!near(rect.width,source.rect.width)||!near(rect.height,source.rect.height)||rect.width<=0||rect.height<=0
    ||!quarter(original.rotation??0)||!quarter(data.rotation??0))return false;
  const dx=rect.x-source.rect.x,dy=rect.y-source.rect.y;
  if(!Number.isFinite(dx)||!Number.isFinite(dy))return false;
  if(!dx&&!dy&&(data.rotation??0)===(original.rotation??0))return false;
  const point=(before:Point2D|undefined,after:Point2D|undefined)=>before===undefined?after===undefined:
    Boolean(after&&near(before.x+dx,after.x)&&near(before.y+dy,after.y));
  if(source.type==='callout'){
    if(!point(original.anchor,data.anchor)||!point(original.knee,data.knee))return false;
    const before=original.leaders??[],after=data.leaders??[];
    if(before.length!==after.length||before.some((b,i)=>{
      const a=after[i];
      return !point(b.anchor,a.anchor)||!point(b.knee,a.knee)
        ||!same({...b,anchor:undefined,knee:undefined},{...a,anchor:undefined,knee:undefined});
    }))return false;
  }
  const ignored=new Set(['rotation','anchor','knee','leaders','nativeEditProvenance','nativeAppearanceDirty','nativeAppearanceRef',
    'nativeAppearanceRect','nativeAppearanceBodyRect','nativeAppearanceRotation','nativeAppearancePageRotation',
    'nativeCalloutAttachment','nativeCalloutLeaderReadOnly','nativeCalloutResizeReadOnly','nativeFreeTextSourceRotation','geometryVersion','normalizedGeometry']);
  return [...new Set([...Object.keys(original),...Object.keys(data)])].every(key=>ignored.has(key)||same(original[key],data[key]));
}
