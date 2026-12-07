import type {AnnotationData,PdfAnnotation,Point2D,Rect} from './types';

const near=(a:number,b:number)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=1e-5;
const quarter=(angle:number)=>Number.isFinite(angle)&&Number.isInteger(angle/90);
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

/** The editable FreeText model stores unrotated leader points. Both the
 * renderer and PDF writer apply data.rotation about the body center. */
export function mapFreeTextBaseGeometry(data:AnnotationData,translate:(p:Point2D)=>Point2D):AnnotationData{
  return {...data,...(data.anchor?{anchor:translate(data.anchor)}:{}),...(data.knee?{knee:translate(data.knee)}:{}),
    ...(data.leaders?{leaders:data.leaders.map(l=>({...l,anchor:translate(l.anchor),...(l.knee?{knee:translate(l.knee)}:{})}))}:{})};
}

export function translateFreeTextBaseGeometry(data:AnnotationData,dx:number,dy:number):AnnotationData{
  return mapFreeTextBaseGeometry(data,p=>({x:p.x+dx,y:p.y+dy}));
}
export function supportsNativeFreeTextGroupScale(item:PdfAnnotation):boolean{
  const data=item.data;
  return ['textbox','callout'].includes(item.type)&&Boolean(data.nativeAppearanceImported&&data.nativeSourceRef
    &&data.nativeFreeTextSourceRotation!==undefined&&!data.nativeAppearanceDirty&&!data.nativeCopySource?.requiresSource
    &&!data.nativeIdentityAmbiguous&&item.rect.width>0&&item.rect.height>0);
}
/** Identify a whole-appearance update, not a style, reflow or individual
 * leader edit. Nonrigid scaling requires explicit group-scale intent. The
 * PDF writer separately verifies the actual source AP. */
export function isNativeFreeTextRigidTransform(source:PdfAnnotation,rect:Rect,data:AnnotationData):boolean{
  const original=source.data;
  if(!['textbox','callout'].includes(source.type)||!original.nativeAppearanceImported
    ||original.nativeFreeTextSourceRotation===undefined||original.nativeIdentityAmbiguous||original.nativeCopySource?.requiresSource
    ||data.nativeCopySource?.requiresSource||!original.nativeSourceRef||data.nativeSourceRef!==original.nativeSourceRef
    ||rect.width<=0||rect.height<=0||source.rect.width<=0||source.rect.height<=0
    ||!quarter(original.rotation??0)||!quarter(data.rotation??0))return false;
  const dx=rect.x-source.rect.x,dy=rect.y-source.rect.y;
  const sx=rect.width/source.rect.width,sy=rect.height/source.rect.height;
  if(![dx,dy,sx,sy].every(Number.isFinite))return false;
  const scaled=!near(sx,1)||!near(sy,1);
  if(scaled&&!data.nativeFreeTextGroupAffine)return false;
  // A quarter-turned body with the same orientation was scaled in its
  // conjugate basis by the planner. A combined reorientation + anisotropic
  // scale is not inferred here; preserve the previous 0/180 allowance.
  const oldAngle=original.rotation??0,newAngle=data.rotation??0;
  if(scaled&&!near(sx,sy)&&(newAngle-oldAngle)%360!==0
    &&(oldAngle%180!==0||newAngle%180!==0))return false;
  if(!dx&&!dy&&!scaled&&(data.rotation??0)===(original.rotation??0))return false;
  const point=(before:Point2D|null|undefined,after:Point2D|null|undefined)=>before==null?after==null:
    Boolean(after&&near(rect.x+(before.x-source.rect.x)*sx,after.x)&&near(rect.y+(before.y-source.rect.y)*sy,after.y));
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
    'nativeCalloutAttachment','nativeCalloutLeaderReadOnly','nativeCalloutResizeReadOnly','nativeFreeTextSourceRotation','nativeFreeTextGroupAffine','geometryVersion','normalizedGeometry']);
  return [...new Set([...Object.keys(original),...Object.keys(data)])].every(key=>ignored.has(key)||same(original[key],data[key]));
}
