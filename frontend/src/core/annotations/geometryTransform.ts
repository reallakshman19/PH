import type { AnnotationData, PdfAnnotation, Point2D, Rect } from './types';
import { getAnnotationLocalPoints, resolveAnnotationPointsSpace } from './pointsSpace';
import { calculateGroupResize } from '@/core/tools/toolInteractionMatrix';
import {translateFreeTextBaseGeometry,mapFreeTextBaseGeometry,supportsNativeFreeTextGroupScale} from './freeTextRigidGeometry';

type NativeMarkupRotationData = AnnotationData & {
  nativeMarkupRotationSourceHash?: string;
  nativeMarkupTurn?: { turns: number; sourceHash: string };
};

/** Initialize geometry only when the application creates a fresh markup. */
export function initializeMarkupDraft(annotation: PdfAnnotation, pageRotation: number): PdfAnnotation {
  if (!['highlight', 'underline', 'strikeout', 'squiggly', 'redaction'].includes(annotation.type)
    || ![0, 90, 180, 270].includes(pageRotation)) return annotation;
  const data: AnnotationData = { ...annotation.data, nativeMarkupDraft: { basisRotation: pageRotation, turns: 0 } };
  if (annotation.type !== 'redaction' && !data.textMarkupQuads) data.textMarkupQuads = [0, 0, 1, 0, 0, 1, 1, 1];
  return { ...annotation, data };
}

/**
 * Rotate supported native markup in displayed page coordinates. Authorization
 * here is only a UI hint; the writer must revalidate the actual source PDF.
 */
export function rotateMarkupQuarterTurn(annotation: PdfAnnotation): Partial<PdfAnnotation> | null {
  if (!['highlight', 'underline', 'strikeout', 'squiggly', 'redaction'].includes(annotation.type)) return null;
  const sourceData = annotation.data as NativeMarkupRotationData;
  const hash = sourceData.nativeMarkupRotationSourceHash;
  const prior = sourceData.nativeMarkupTurn;
  const draft = sourceData.nativeMarkupDraft;
  const validDraft = Boolean(draft && !hash && !prior && !sourceData.nativeSourceRef && !sourceData.nativeOriginalName
    && !sourceData.nativeCopySource?.requiresSource && [0, 90, 180, 270].includes(draft.basisRotation)
    && Number.isInteger(draft.turns) && draft.turns >= 0 && draft.turns <= 3);
  // An unresolved copy of native artwork needs separate writer handling.
  if (sourceData.nativeIdentityAmbiguous || (!validDraft && (!hash || draft !== undefined || sourceData.nativeCopySource))) return null;
  if (prior && (prior.sourceHash !== hash || !Number.isInteger(prior.turns) || prior.turns < 1 || prior.turns > 3)) return null;
  const { x, y, width, height } = annotation.rect;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  const rect = { x: x + (width - height) / 2, y: y + (height - width) / 2, width: height, height: width };
  if (!Object.values(rect).every(Number.isFinite)) return null;

  const quads = sourceData.textMarkupQuads;
  if (annotation.type === 'redaction') {
    if (quads !== undefined) return null;
  } else {
    if (!Array.isArray(quads) || quads.length < 8 || quads.length > 256 * 8 || quads.length % 8
      || quads.some((value) => !Number.isFinite(value) || value < -1e-6 || value > 1 + 1e-6)) return null;
    // Support both common PDF point orders, but do not enable rotation for a
    // collapsed or concave quad with unknown semantics.
    for (let i = 0; i < quads.length; i += 8) {
      const points = Array.from({ length: 4 }, (_, j) => ({ x: quads[i + j * 2], y: quads[i + j * 2 + 1] }));
      const convex = (indices: number[]) => {
        const cross = indices.map((index, j) => {
          const a = points[index]; const b = points[indices[(j + 1) % 4]]; const c = points[indices[(j + 2) % 4]];
          return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
        });
        return cross.every((v) => v > 1e-12) || cross.every((v) => v < -1e-12);
      };
      if (!convex([0, 1, 2, 3]) && !convex([0, 1, 3, 2])) return null;
    }
  }

  const data: NativeMarkupRotationData = { ...sourceData };
  if (quads) data.textMarkupQuads = quads.map((_value, index) => index % 2 === 0 ? 1 - quads[index + 1] : quads[index - 1]);
  if (validDraft && draft) {
    data.nativeMarkupDraft = { ...draft, turns: (draft.turns + 1) % 4 };
  } else {
    const turns = ((prior?.turns ?? 0) + 1) % 4;
    if (turns && hash) data.nativeMarkupTurn = { turns, sourceHash: hash };
    else delete data.nativeMarkupTurn;
  }
  delete data.normalizedGeometry;
  delete data.geometryVersion;
  return { rect, data };
}

/** Rotate a square/circle annotation and its selection box as one undoable edit. */
export function rotateBoxShapeQuarterTurn(annotation: PdfAnnotation): Partial<PdfAnnotation> | null {
  if (annotation.type !== 'shape-rect' && annotation.type !== 'shape-ellipse' && annotation.type !== 'shape-cloud') return null;
  const { x, y, width, height } = annotation.rect;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  const prior = annotation.data.nativeBoxShapeTurn;
  const hash = prior?.sourceHash ?? annotation.data.nativeBoxShapeSourceHash;
  // Clouds have no app-generated AP yet: only a source-backed, validated
  // native appearance can be transformed without inventing artwork.
  if (annotation.type === 'shape-cloud' && (!annotation.data.nativeBoxShapeImported || !annotation.data.nativeBoxShapeHasAppearance || !hash)) return null;
  if (annotation.data.nativeBoxShapeImported && (!hash || hash !== annotation.data.nativeBoxShapeSourceHash)) return null;
  const previous = prior?.turns ?? 0;
  if (!Number.isInteger(previous) || previous < 0 || previous > 3) return null;
  const turns = (previous + 1) % 4;
  const data = { ...annotation.data };
  if (turns) data.nativeBoxShapeTurn = { turns, ...(hash ? { sourceHash: hash } : {}) };
  else delete data.nativeBoxShapeTurn;
  delete data.normalizedGeometry;
  delete data.geometryVersion;
  const cx = x + width / 2; const cy = y + height / 2;
  return { rect: { x: cx - height / 2, y: cy - width / 2, width: height, height: width }, data };
}

/** Rotate a polygon in screen/page coordinates about its current center. */
export function rotatePolygonQuarterTurn(annotation: PdfAnnotation): Partial<PdfAnnotation> | null {
  if (annotation.type !== 'shape-polygon') return null;
  const { x, y, width, height } = annotation.rect;
  const points = annotation.data.points;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0
    || !points || points.length < 6 || points.length % 2 || !points.every(Number.isFinite)) return null;
  const cx = x + width / 2; const cy = y + height / 2;
  const rotated: number[] = [];
  for (let i = 0; i < points.length; i += 2) {
    rotated.push(cx - (points[i + 1] - cy), cy + (points[i] - cx));
  }
  const data = { ...annotation.data, points: rotated } as AnnotationData & { nativePolygonQuarterTurns?: number };
  const previous = data.nativePolygonQuarterTurns ?? 0;
  if (!Number.isInteger(previous) || previous < 0 || previous > 3) return null;
  const turns = (previous + 1) % 4;
  if (turns) data.nativePolygonQuarterTurns = turns;
  else delete data.nativePolygonQuarterTurns;
  // Cached normalized geometry describes the old rectangle and vertices.
  delete data.normalizedGeometry;
  delete data.geometryVersion;
  return { rect: { x: cx - height / 2, y: cy - width / 2, width: height, height: width }, data };
}

/** Rotate every stroke in page space with its selection rectangle. */
export function rotateInkQuarterTurn(annotation: PdfAnnotation): Partial<PdfAnnotation> | null {
  if (annotation.type !== 'ink') return null;
  const { x, y, width, height } = annotation.rect;
  const paths = annotation.data.paths;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0
    || !paths?.length || paths.some((path) => !Array.isArray(path) || path.length < 4 || path.length % 2 || !path.every(Number.isFinite)
      || !path.some((value, i) => i % 2 === 0 && (value !== path[0] || path[i + 1] !== path[1])))) return null;
  const cx = x + width / 2; const cy = y + height / 2;
  const rotated = paths.map((path) => {
    const result: number[] = [];
    for (let i = 0; i < path.length; i += 2) result.push(cx - (path[i + 1] - cy), cy + (path[i] - cx));
    return result;
  });
  const data = { ...annotation.data, paths: rotated } as AnnotationData & { nativeInkQuarterTurns?: number };
  const previous = data.nativeInkQuarterTurns ?? 0;
  if (!Number.isInteger(previous) || previous < 0 || previous > 3) return null;
  const turns = (previous + 1) % 4;
  if (turns) data.nativeInkQuarterTurns = turns;
  else delete data.nativeInkQuarterTurns;
  delete data.normalizedGeometry;
  delete data.geometryVersion;
  return { rect: { x: cx - height / 2, y: cy - width / 2, width: height, height: width }, data };
}

/** Rotate the ordered endpoints of a line in page space about its center. */
export function rotateLineQuarterTurn(annotation: PdfAnnotation): Partial<PdfAnnotation> | null {
  if (annotation.type !== 'line' && annotation.type !== 'arrow') return null;
  const { x, y, width, height } = annotation.rect; const points = annotation.data.points;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0 || !points || points.length !== 4
    || !points.every(Number.isFinite) || (points[0] === points[2] && points[1] === points[3])) return null;
  const cx = x + width / 2; const cy = y + height / 2;
  const rect = { x: cx - height / 2, y: cy - width / 2, width: height, height: width };
  const rotated: number[] = [];
  for (let i = 0; i < 4; i += 2) rotated.push(cx - (y + points[i + 1] - cy) - rect.x, cy + (x + points[i] - cx) - rect.y);
  const data = { ...annotation.data, points: rotated } as AnnotationData & { nativeLineQuarterTurns?: number };
  const previous = data.nativeLineQuarterTurns ?? 0;
  if (!Number.isInteger(previous) || previous < 0 || previous > 3) return null;
  const turns = (previous + 1) % 4;
  if (turns) data.nativeLineQuarterTurns = turns;
  else delete data.nativeLineQuarterTurns;
  delete data.normalizedGeometry;
  delete data.geometryVersion;
  return { rect, data };
}

/** Keep page-space geometry attached to its rectangle when it is moved or resized. */
export function remapAnnotationGeometry(
  annotation: PdfAnnotation,
  nextRect: Rect,
  nextData: AnnotationData = annotation.data,
): AnnotationData {
  const previous = annotation.rect;
  if (previous.x === nextRect.x && previous.y === nextRect.y
    && previous.width === nextRect.width && previous.height === nextRect.height) return nextData;

  const mapX = (x: number) => nextRect.x + (previous.width ? (x - previous.x) * nextRect.width / previous.width : x - previous.x);
  const mapY = (y: number) => nextRect.y + (previous.height ? (y - previous.y) * nextRect.height / previous.height : y - previous.y);
  const mapPairs = (values: number[]) => values.map((value, index) => index % 2 ? mapY(value) : mapX(value));
  let result = nextData;
  const replace = (patch: Partial<AnnotationData>) => { result = { ...result, ...patch }; };

  // Remap absolute page-space points (polygons, area takeoffs, page-space lines/polylines) and ink paths.
  const isPageSpacePoints =
    annotation.type === 'shape-polygon' ||
    annotation.type === 'area-takeoff' ||
    resolveAnnotationPointsSpace(annotation) === 'page';

  if (isPageSpacePoints && annotation.data.points && nextData.points === annotation.data.points) {
    replace({ points: mapPairs(annotation.data.points) });
  }
  if (annotation.type === 'ink' && annotation.data.paths
    && nextData.paths === annotation.data.paths) replace({ paths: annotation.data.paths.map(mapPairs) });

  return result;
}

/** Apply one displacement to all absolute callout points. Individual box-only
 * dragging deliberately does not use this operation. */
export function translateCalloutLeaderData(data: AnnotationData, dx: number, dy: number): AnnotationData {
  const translate = (p: Point2D): Point2D => ({x:p.x+dx,y:p.y+dy});
  return {
    ...data,
    ...(data.anchor ? {anchor:translate(data.anchor)} : {}),
    ...(data.knee ? {knee:translate(data.knee)} : {}),
    ...(data.leaders ? {leaders:data.leaders.map(leader=>({
      ...leader,anchor:translate(leader.anchor),
      ...(leader.knee ? {knee:translate(leader.knee)} : {}),
    }))} : {}),
  };
}

/** Use a rigid translation for an entire selection, including leader points
 * outside their text boxes. Existing off-page geometry is not silently
 * resized or pulled back into the page; movement cannot worsen its overflow. */
export function boundGroupTranslation(
  items: readonly {rect: Rect; data?: AnnotationData}[],
  dx: number, dy: number, pageWidth: number, pageHeight: number,
): Point2D {
  if (!items.length || ![dx,dy,pageWidth,pageHeight].every(Number.isFinite) || pageWidth<=0 || pageHeight<=0) return {x:dx,y:dy};
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  const include=(x:number,y:number)=>{
    if (!Number.isFinite(x)||!Number.isFinite(y)) return;
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
  };
  for(const {rect,data} of items){
    include(rect.x,rect.y);include(rect.x+rect.width,rect.y+rect.height);
    for(const p of [data?.anchor,data?.knee,...(data?.leaders??[]).flatMap(leader=>[leader.anchor,leader.knee])]) if(p)include(p.x,p.y);
  }
  if(!Number.isFinite(left))return{x:dx,y:dy};
  const bounded=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
  return {x:bounded(dx,Math.min(0,-left),Math.max(0,pageWidth-right)),
    y:bounded(dy,Math.min(0,-top),Math.max(0,pageHeight-bottom))};
}

/** Shared page-local group transform planning. Existing native quarter-turn
 * handlers remain responsible for source appearance semantics. */
export type AnnotationGroupTransform = {kind:'rotate-clockwise'} | {kind:'resize';scaleX:number;scaleY:number};
export interface AnnotationGroupPatch {id:string;data:Partial<PdfAnnotation>}

export function annotationGroupBounds(items: readonly PdfAnnotation[]): Rect {
  let x=Infinity,y=Infinity,r=-Infinity,b=-Infinity;
  for (const item of items) {
    const rect=item.rect;
    x=Math.min(x,rect.x); y=Math.min(y,rect.y);
    r=Math.max(r,rect.x+rect.width); b=Math.max(b,rect.y+rect.height);
  }
  return {x,y,width:r-x,height:b-y};
}

function groupRotationPatch(item:PdfAnnotation, group:Rect): Partial<PdfAnnotation>|null {
  const center={x:group.x+group.width/2,y:group.y+group.height/2};
  const rotate=(point:Point2D):Point2D=>({x:center.x-(point.y-center.y),y:center.y+(point.x-center.x)});
  const rotatedCenter=rotate({x:item.rect.x+item.rect.width/2,y:item.rect.y+item.rect.height/2});
  if(item.type==='textbox'||item.type==='callout'||item.type==='stamp'){
    const d=item.data;
    // Text and stamp renderers already rotate content about the body center.
    // Keep the logical body dimensions; swapping them would rotate twice.
    if(item.type==='stamp'&&(d.nativeStampRotationReadOnly
      ||(d.nativeStampAppearanceKind==='imported'&&!d.hasCustomAppearance)))return null;
    const nativeRigid=d.nativeAppearanceImported&&d.nativeFreeTextSourceRotation!==undefined&&!d.nativeAppearanceDirty
      &&!d.nativeCopySource?.requiresSource&&!d.nativeIdentityAmbiguous;
    if(item.type==='callout'&&(d.nativeCalloutLeaderReadOnly||d.nativeCalloutResizeReadOnly||d.nativeInterop?.richText||d.nativeAppearanceImported)&&!nativeRigid)return null;
    if(item.type==='textbox'&&(d.nativeInterop?.richText||d.nativeAppearanceImported)&&!nativeRigid)return null;
    if(!Number.isFinite(d.rotation??0))return null;
    const rect={...item.rect,x:rotatedCenter.x-item.rect.width/2,y:rotatedCenter.y-item.rect.height/2};
    // Leaders are stored in the unrotated body basis. Translating that basis
    // and advancing the angle performs exactly one physical group rotation.
    const data:AnnotationData={...(item.type==='callout'?translateFreeTextBaseGeometry(d,rect.x-item.rect.x,rect.y-item.rect.y):d),
      rotation:((d.rotation??0)+90)%360};
    return {rect,data};
  }
  let patch:Partial<PdfAnnotation>|null=null;
  switch(item.type) {
    case 'shape-rect':case 'shape-ellipse':case 'shape-cloud': patch=rotateBoxShapeQuarterTurn(item);break;
    case 'shape-polygon':patch=rotatePolygonQuarterTurn(item);break;
    case 'ink':patch=rotateInkQuarterTurn(item);break;
    case 'line':case 'arrow': {
      // The existing native line turn operates in rectangle-local space.
      const local=getAnnotationLocalPoints(item);
      patch=rotateLineQuarterTurn({...item,data:{...item.data,points:local,coordinateSpace:'rect-local'}});
      break;
    }
    case 'highlight':case 'underline':case 'strikeout':case 'squiggly':case 'redaction':
      patch=rotateMarkupQuarterTurn(item);break;
  }
  if(!patch?.rect||!patch.data)return null;
  const nextRect={...patch.rect,x:rotatedCenter.x-patch.rect.width/2,y:rotatedCenter.y-patch.rect.height/2};
  const rotated={...item,rect:patch.rect,data:patch.data};
  return {rect:nextRect,data:remapAnnotationGeometry(rotated,nextRect)};
}

const nativeGroupMember = (a:PdfAnnotation)=>Boolean(a.data.nativeSourceRef||a.data.nativeOriginalName
  ||a.data.nativeCopySource?.requiresSource||a.data.nativeAppearanceImported);

export function retainNativeFreeTextDuringGroupResize(item:PdfAnnotation):boolean {
  return !item.data.locked && (item.type==='textbox'||item.type==='callout')
    && item.data.nativeAppearanceImported===true
    && (!supportsNativeFreeTextGroupScale(item)||!Number.isInteger((item.data.rotation??0)/90));
}

function rotateAbout(point:Point2D,center:Point2D,angle:number):Point2D {
  const radians=angle*Math.PI/180;
  const x=point.x-center.x,y=point.y-center.y;
  const cos=Math.cos(radians),sin=Math.sin(radians);
  return {x:center.x+x*cos-y*sin,y:center.y+x*sin+y*cos};
}

export interface AnnotationGroupResizePlan {
  updates:AnnotationGroupPatch[];
  retainedNativeFreeText:string[];
}

/** Group scaling is defined in view space. The native FreeText Form and its
 * leaders are stored in the unrotated body frame; use a single exact factor
 * for uniform scale and conjugate the axis factors at genuine quarter turns.
 * A foreign appearance without a verified body frame must remain untouched. */
export function planAnnotationGroupResizeDetailed(items:readonly PdfAnnotation[],scaleX:number,scaleY:number):AnnotationGroupResizePlan {
  const empty={updates:[],retainedNativeFreeText:[]};
  if(!items.length||![scaleX,scaleY].every(v=>Number.isFinite(v)&&v>0)||(scaleX===1&&scaleY===1))return empty;
  const group=annotationGroupBounds(items);
  if(![group.x,group.y,group.width,group.height].every(Number.isFinite)||group.width<=0||group.height<=0)return empty;
  const retained=items.filter(retainNativeFreeTextDuringGroupResize).map(item=>item.id);
  const withheld=new Set(retained);
  const uniform=Math.abs(scaleX-scaleY)<=1e-10*Math.max(scaleX,scaleY);
  const shared=Math.max(scaleX,16/group.width,16/group.height);
  const sx=uniform?shared:Math.max(16/group.width,scaleX);
  const sy=uniform?shared:Math.max(16/group.height,scaleY);
  const eligible=items.filter(a=>!withheld.has(a.id)&&!a.data.locked
    &&(supportsNativeFreeTextGroupScale(a)||(!a.data.nativeCalloutResizeReadOnly&&!a.data.nativeCalloutLeaderReadOnly)));
  const types=eligible.map(a=>{
    const geometry=!nativeGroupMember(a)&&['line','arrow','ink'].includes(a.type)&&!a.data.isDimension&&!a.data.isPipeRun;
    const fixedNative=nativeGroupMember(a)&&!a.data.nativeBoxShapeGenerated;
    return {id:a.id,rect:a.rect,type:geometry?'shape-rect':fixedNative?'fixed-native':a.type};
  });
  const rects=calculateGroupResize(group,types,group.width*(sx-1),group.height*(sy-1));
  const map=(p:Point2D):Point2D=>({x:group.x+(p.x-group.x)*sx,y:group.y+(p.y-group.y)*sy});
  const updates=eligible.flatMap(item=>{
    let rect=rects[item.id];
    const before=item.rect;
    const angle=item.data.rotation??0;
    const center={x:before.x+before.width/2,y:before.y+before.height/2};
    const newCenter=map(center);
    if(supportsNativeFreeTextGroupScale(item)){
      const swap=!uniform&&Math.abs(angle%180)===90;
      const ax=swap?sy:sx,ay=swap?sx:sy;
      const width=before.width*ax,height=before.height*ay;
      // Do not round these axes independently: the writer rechecks the Form
      // affine and its unrounded leader geometry rather than changing its AP.
      rect={x:newCenter.x-width/2,y:newCenter.y-height/2,width,height};
      if(!Object.values(rect).every(Number.isFinite)||width<=0||height<=0||JSON.stringify(rect)===JSON.stringify(before))return [];
      const data={...mapFreeTextBaseGeometry(remapAnnotationGeometry(item,rect),p=>({
        x:rect.x+(p.x-before.x)*ax,y:rect.y+(p.y-before.y)*ay,
      })),nativeFreeTextGroupAffine:true};
      return [{id:item.id,data:{rect,data}}];
    }
    if(!rect||Object.values(rect).some(v=>!Number.isFinite(v))||JSON.stringify(rect)===JSON.stringify(before))return [];
    let data=remapAnnotationGeometry(item,rect);
    if(item.data.points&&resolveAnnotationPointsSpace(item)==='rect-local'&&(rect.width!==before.width||rect.height!==before.height)){
      data={...data,points:item.data.points.map((v,i)=>v*(i%2?(before.height?rect.height/before.height:1):(before.width?rect.width/before.width:1)))};
    }
    if(item.type==='callout'&&!nativeGroupMember(item)){
      const bodyCenter={x:rect.x+rect.width/2,y:rect.y+rect.height/2};
      // Leaders are rendered with the body's rotation; map their displayed
      // point once and store it back in that body's unrotated coordinate frame.
      data=mapFreeTextBaseGeometry(data,p=>angle
        ? rotateAbout(map(rotateAbout(p,center,angle)),bodyCenter,-angle)
        : map(p));
    }
    return [{id:item.id,data:{rect,data}}];
  });
  return {updates,retainedNativeFreeText:retained};
}

export function planAnnotationGroupResize(items:readonly PdfAnnotation[],scaleX:number,scaleY:number):AnnotationGroupPatch[] {
  return planAnnotationGroupResizeDetailed(items,scaleX,scaleY).updates;
}

export function planAnnotationGroupTransform(items:readonly PdfAnnotation[], transform:AnnotationGroupTransform):AnnotationGroupPatch[]{
  const pages=new Map<number,PdfAnnotation[]>();
  for(const item of items){const group=pages.get(item.pageNumber)??[];group.push(item);pages.set(item.pageNumber,group);}
  return [...pages.values()].flatMap(group=>{
    if(transform.kind==='resize')return planAnnotationGroupResize(group,transform.scaleX,transform.scaleY);
    const bounds=annotationGroupBounds(group);
    return group.flatMap(item=>{
      if(item.data.locked)return [];
      const data=groupRotationPatch(item,bounds);
      return data?[{id:item.id,data}]:[];
    });
  });
}

export type GroupLayoutOperation =
  | {kind:'align';mode:'left'|'right'|'top'|'bottom'|'center-horizontal'|'center-vertical'}
  | {kind:'distribute';mode:'horizontal'|'vertical'}
  | {kind:'nudge';dx:number;dy:number};

/** Layout is page-local and does not rewrite unrelated geometry. Locked
 * objects remain alignment references, but are never moved. Distribution
 * retains the existing unlocked endpoint convention. */
export function planAnnotationGroupLayout(items:readonly PdfAnnotation[],operation:GroupLayoutOperation):AnnotationGroupPatch[]{
  const pages=new Map<number,PdfAnnotation[]>();
  for(const item of items){
    if(![item.rect.x,item.rect.y,item.rect.width,item.rect.height].every(Number.isFinite))continue;
    const group=pages.get(item.pageNumber)??[];group.push(item);pages.set(item.pageNumber,group);
  }
  const updates:AnnotationGroupPatch[]=[];
  const move=(item:PdfAnnotation,x:number,y:number)=>{
    if(item.data.locked||!Number.isFinite(x)||!Number.isFinite(y)||(x===item.rect.x&&y===item.rect.y))return;
    const rect={...item.rect,x,y};
    let data=remapAnnotationGeometry(item,rect);
    // A whole-group layout operation translates all app-owned callout
    // branches. Imported callouts retain their original writer semantics.
    const appCallout=!item.data.nativeAppearanceImported&&!item.data.nativeSourceRef&&!item.data.nativeCopySource?.requiresSource&&!item.data.nativeCalloutLeaderReadOnly;
    const rigidNative=item.data.nativeAppearanceImported&&item.data.nativeFreeTextSourceRotation!==undefined&&!item.data.nativeAppearanceDirty
      &&!item.data.nativeCopySource?.requiresSource&&!item.data.nativeIdentityAmbiguous;
    if(item.type==='callout'&&(appCallout||rigidNative))data=translateFreeTextBaseGeometry(data,x-item.rect.x,y-item.rect.y);
    updates.push({id:item.id,data:{rect,data}});
  };
  for(const members of pages.values()){
    if(operation.kind==='nudge'){
      for(const item of members)move(item,Math.round((item.rect.x+operation.dx)*100)/100,Math.round((item.rect.y+operation.dy)*100)/100);
    }else if(operation.kind==='align'&&members.length>=2){
      const bounds=annotationGroupBounds(members);
      for(const item of members){
        let {x,y}=item.rect;
        switch(operation.mode){
          case 'left':x=bounds.x;break;
          case 'right':x=bounds.x+bounds.width-item.rect.width;break;
          case 'top':y=bounds.y;break;
          case 'bottom':y=bounds.y+bounds.height-item.rect.height;break;
          case 'center-horizontal':x=bounds.x+(bounds.width-item.rect.width)/2;break;
          case 'center-vertical':y=bounds.y+(bounds.height-item.rect.height)/2;break;
        }
        move(item,x,y);
      }
    }else if(operation.kind==='distribute'){
      const horizontal=operation.mode==='horizontal';
      const pos=(a:PdfAnnotation)=>horizontal?a.rect.x:a.rect.y;
      const size=(a:PdfAnnotation)=>horizontal?a.rect.width:a.rect.height;
      const sorted=members.filter(a=>!a.data.locked).sort((a,b)=>pos(a)-pos(b));
      if(sorted.length<3)continue;
      const middle=sorted.slice(1,-1);
      const start=pos(sorted[0])+size(sorted[0]);
      const gap=(pos(sorted[sorted.length-1])-start-middle.reduce((sum,a)=>sum+size(a),0))/(middle.length+1);
      let cursor=start+gap;
      for(const item of middle){
        move(item,horizontal?cursor:item.rect.x,horizontal?item.rect.y:cursor);
        cursor+=size(item)+gap;
      }
    }
  }
  return updates;
}
