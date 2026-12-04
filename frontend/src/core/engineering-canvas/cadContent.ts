import type {AffineMatrix2D,CadPathSubpath,Point2D} from '../cad-geometry/types';
import {transformPoint,multiplyAffineMatrices} from '../cad-geometry/matrix';
import type {SceneRect} from '../cad-geometry/sourceScene';

export type CadContentSource={documentFingerprint:string;pageNumber:number;targetId:string;kind:'native-pdf'|'ocr'|'reference-crop'};
export type CadContentCell={id:string;text:string;rect:SceneRect;rowSpan?:number;colSpan?:number};
type Frame={matrix:AffineMatrix2D;width:number;height:number;source?:CadContentSource};
export type CadContent=Frame&({kind:'text';text:string}|{kind:'table';cells:CadContentCell[]}|{kind:'image';png:string});

function rect(value:unknown):SceneRect {
  const r=value as SceneRect;
  if(!r||![r.x,r.y,r.width,r.height].every(Number.isFinite)||r.width<=0||r.height<=0)throw Error('Invalid content bounds.');
  return {x:r.x,y:r.y,width:r.width,height:r.height};
}
export function parseCadContent(value:unknown):CadContent{
  const c=value as CadContent;
  if(!c||!['text','table','image'].includes(c.kind)||!Array.isArray(c.matrix)||c.matrix.length!==6||
    !c.matrix.every(Number.isFinite)||!Number.isFinite(c.width)||!Number.isFinite(c.height)||c.width<=0||c.height<=0||
    Math.abs(c.matrix[0]*c.matrix[3]-c.matrix[1]*c.matrix[2])<1e-12)throw Error('Invalid CAD content frame.');
  const base:Frame={matrix:[...c.matrix] as AffineMatrix2D,width:c.width,height:c.height};
  if(c.source){
    const s=c.source;
    if(typeof s.documentFingerprint!=='string'||!s.documentFingerprint||typeof s.targetId!=='string'||!s.targetId||
      !Number.isSafeInteger(s.pageNumber)||s.pageNumber<1||!['native-pdf','ocr','reference-crop'].includes(s.kind))throw Error('Invalid CAD content source.');
    base.source={documentFingerprint:s.documentFingerprint,targetId:s.targetId,pageNumber:s.pageNumber,kind:s.kind};
  }
  if(c.kind==='text'){
    if(typeof c.text!=='string'||!c.text.trim())throw Error('Empty CAD text.');
    return {...base,kind:'text',text:c.text};
  }
  if(c.kind==='table'){
    if(!Array.isArray(c.cells)||!c.cells.length)throw Error('Empty CAD table.');
    const seen=new Set<string>();
    const cells=c.cells.map(cell=>{
      if(!cell||typeof cell.id!=='string'||seen.has(cell.id)||typeof cell.text!=='string')throw Error('Invalid CAD table cell.');
      seen.add(cell.id);
      const r=rect(cell.rect);
      const span=(n:number|undefined)=>n===undefined?undefined:Number.isSafeInteger(n)&&n>0?n:(()=>{throw Error('Invalid cell span.');})();
      return {id:cell.id,text:cell.text,rect:r,rowSpan:span(cell.rowSpan),colSpan:span(cell.colSpan)};
    });
    return {...base,kind:'table',cells};
  }
  if(typeof c.png!=='string'||!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(c.png))throw Error('Invalid CAD PNG resource.');
  return {...base,kind:'image',png:c.png};
}
export function contentEnvelope(c:CadContent):CadPathSubpath{
  const points:Point2D[]=[{x:0,y:0},{x:c.width,y:0},{x:c.width,y:c.height},{x:0,y:c.height}].map(p=>transformPoint(p,c.matrix));
  return {points,isClosed:true,operations:[{type:'move',point:points[0]},...points.slice(1).map(point=>({type:'line' as const,point})),{type:'close'}]};
}
export function transformContent(c:CadContent,m:AffineMatrix2D):CadContent{
  return parseCadContent({...c,matrix:multiplyAffineMatrices(c.matrix,m)});
}
export function frameForRect(r:SceneRect):Frame{
  const b=rect(r);return {matrix:[1,0,0,1,b.x,b.y],width:b.width,height:b.height};
}
