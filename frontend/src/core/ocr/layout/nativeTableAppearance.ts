import type {SourceScene} from '../../cad-geometry/sourceScene';
import type {OcrTableBlock,PdfRect} from '../types';
import type {WriterTableCellStyle} from '../../writer-v2/types';
const right=(r:PdfRect)=>r.x+r.width,bottom=(r:PdfRect)=>r.y+r.height;
const area=(r:PdfRect)=>r.width*r.height;
const contains=(a:PdfRect,b:PdfRect,t:number)=>a.x<=b.x+t&&a.y<=b.y+t&&right(a)>=right(b)-t&&bottom(a)>=bottom(b)-t;
/** Only explicitly painted, axis-aligned rectangles with opaque fill qualify.
 * Avoid treating arbitrary paths, page backgrounds or stroke bounds as shading.
 * Coordinates are the shared displayed source scene, not another PDF parser. */
export function applyNativeTableAppearance(table:OcrTableBlock,scene:SourceScene,tolerance:number):OcrTableBlock{
 const fills=scene.paths.flatMap(path=>{
  if(!path.fillColor||!/^#[0-9a-f]{6}$/i.test(path.fillColor)||path.fillAlpha!==undefined&&path.fillAlpha!==1||path.clips?.length||path.subpaths.length!==1)return [];
  if(!/fill/i.test(path.paintingOp))return [];
  const sub=path.subpaths[0],pts=sub.operations.flatMap(op=>op.type==='move'||op.type==='line'?[op.point]:[]);
  if(!sub.isClosed||pts.length<4||pts.length>5||sub.operations.some(op=>op.type==='curve'))return [];
  const x=Math.min(...pts.map(p=>p.x)),y=Math.min(...pts.map(p=>p.y));
  const rect={x,y,width:Math.max(...pts.map(p=>p.x))-x,height:Math.max(...pts.map(p=>p.y))-y};
  if(area(rect)<=0||area(rect)>area(table.rect)*1.05||!contains(table.rect,rect,tolerance))return [];
  if(pts.some(p=>Math.min(Math.abs(p.x-x),Math.abs(p.x-right(rect)))>tolerance||Math.min(Math.abs(p.y-y),Math.abs(p.y-bottom(rect)))>tolerance))return [];
  if(new Set(pts.map(p=>(Math.abs(p.x-x)<=tolerance?'l':'r')+(Math.abs(p.y-y)<=tolerance?'t':'b'))).size!==4)return [];
  return [{rect,color:path.fillColor}];
 });
 if(!fills.length)return table;
 return {...table,rows:table.rows.map(row=>({...row,cells:row.cells.map(cell=>{
  const fill=fills.filter(f=>contains(f.rect,cell.bbox,tolerance)).at(-1);
  if(!fill)return cell;
  const sourceStyle:WriterTableCellStyle={...cell.sourceStyle,backgroundColor:fill.color};
  return {...cell,sourceStyle};
 })}))};
}
