import { OPS } from 'pdfjs-dist';
import { readNativePageOperators } from '../document-source/nativePageOperators';
import { extractVectorsFromOperatorList } from '../cad-geometry/pdfOperatorVectorExtractor';
import { invertAffineMatrix, transformPoint } from '../cad-geometry/matrix';
import type { AffineMatrix2D } from '../cad-geometry/types';
import { loadPdfDocumentForOcrRasterizer, type RasterizedPdfPage } from '../ocr/pdfPageRasterizer';
import { controlPoints, type Segment, type VectorCurve } from './vectorChart';
import type { Point } from './manualChart';

/** Harvest raw painted subpaths, never the simplified CAD geometry. The crop
 * transform is the same one emitted by the OCR rasterizer, including rotation. */
export async function loadChartCurves(bytes:Uint8Array,crop:RasterizedPdfPage,signal:AbortSignal):Promise<VectorCurve[]>{
 const transform=crop.pixelToPdfTransform;
 if(!transform||!crop.rasterWidth||!crop.rasterHeight)throw new Error('Chart crop coordinate transform unavailable.');
 const inverse=invertAffineMatrix([...transform] as AffineMatrix2D);
 if(!inverse)throw new Error('Chart crop transform is singular.');
 const map=(p:Point):Point=>{const q=transformPoint(p,inverse);return {x:q.x/crop.rasterWidth,y:q.y/crop.rasterHeight};};
 const doc=await loadPdfDocumentForOcrRasterizer(bytes);
 try{
  if(signal.aborted)return [];
  const page=await doc.getPage(crop.pageIndex+1);
  const ops=page.getOperatorList?await readNativePageOperators(page,'default',signal):undefined;
  if(signal.aborted||!ops)return [];
  const result=extractVectorsFromOperatorList({fnArray:ops.fnArray,argsArray:ops.argsArray??[],ops:OPS as unknown as Record<string,number>},{pageNumber:crop.pageNumber,extractOptions:{pathsOnly:true,includeFillOnlyPaths:false,minSegmentLength:0}});
  const curves:VectorCurve[]=[];
  for(const path of result.geometry.paths){
   for(const [i,sub] of subpaths(path.subpaths)){
    let current:Point|undefined,first:Point|undefined;
    const segments:Segment[]=[];
    for(const op of sub.operations){
     if(op.type==='move'){current=first=map(op.point);}
     else if(op.type==='line'){const b=map(op.point);if(current)segments.push({kind:'line',a:current,b});current=b;}
     else if(op.type==='curve'){const d=map(op.p3);if(current)segments.push({kind:'cubic',a:current,b:map(op.p1),c:map(op.p2),d});current=d;}
     else if(op.type==='close'&&current&&first){segments.push({kind:'line',a:current,b:first});current=first;}
    }
    const within=segments.filter(s=>{const points=controlPoints(s);return points.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y))&&Math.max(...points.map(p=>p.x))>=0&&Math.min(...points.map(p=>p.x))<=1&&Math.max(...points.map(p=>p.y))>=0&&Math.min(...points.map(p=>p.y))<=1;});
    if(within.length)curves.push({id:path.id+'-'+i,color:path.strokeColor??'#000000',segments:within,dash:path.dashArray,source:'vector'});
   }
  }
  return curves;
 }finally{await doc.destroy?.();}
}
function subpaths<T>(items:T[]):Array<[number,T]>{return items.map((item,i)=>[i,item]);}
