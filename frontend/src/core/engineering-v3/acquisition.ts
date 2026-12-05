import type {PDFPageProxy} from 'pdfjs-dist';
import {pathSegments,segmentEnvelope} from '../engineering-canvas/curveIntersections';
import {sceneIntersects} from '../cad-geometry/sourceScene';
import type {AffineMatrix2D} from '../cad-geometry/types';
import type {OcrPageResult} from '../ocr/types';
import {PdfRendererAdapter} from '../../adapters/pdf-renderer/PdfRendererAdapter';
import {contentFromOcrPage} from '../engineering-canvas/ocrCanvasBridge';
import {vectorizeRasterImage} from '../raster-vectorize/rasterVectorizeClient';
import {pixelPolylineToPdfPoints} from '../raster-vectorize/pixelToPdfCoords';
import {rasterStrokeWidths} from './medial';
import type {AcquiredRegion,RegionInput,RegionProfile,RasterTrace} from './contracts';

/** Read-only acquisition. OCR is supplied by its existing caller; never mutate its store. */
export async function acquireRegion(page:PDFPageProxy,input:RegionInput,profile:RegionProfile,ocrPage?:OcrPageResult,signal?:AbortSignal):Promise<AcquiredRegion>{
  const notes:string[]=[],raster:RasterTrace[]=[];
  let paths:AcquiredRegion['paths']=[],text:AcquiredRegion['text']=[],ocr:AcquiredRegion['ocr']=[];
  let images=0;
  if(profile.source!=='raster'){
    try{
      const result=await PdfRendererAdapter.extractPageVectors(page,{pathsOnly:true,regionRect:input.region.rect,includeTextAnchors:true,minSegmentLength:0},signal);
      // Scope complete native paths after harvest; retain paint order and original IDs.
      paths=result.geometry.paths.filter(p=>pathSegments(p).some(s=>sceneIntersects(segmentEnvelope(s),input.region.rect)));
      text=result.textAnchors;images=result.imageXObjectCount;
    }catch(e){signal?.throwIfAborted();notes.push('Native acquisition: '+String(e));}
  }
  if(ocrPage&&ocrPage.pageNumber===input.region.pageNumber){
    try{ocr=contentFromOcrPage(ocrPage,input.documentId,page.getViewport({scale:1}).transform as AffineMatrix2D,input.region.rect);}
    catch(e){notes.push('OCR projection: '+String(e));}
  }
  if(profile.source==='raster'||profile.source==='hybrid'||(profile.source==='auto'&&(images>0||!paths.length))){
    try{
      const image=await PdfRendererAdapter.rasterizePageRegion(page,{scale:2,regionRect:input.region.rect,signal,includeNativeAnnotations:false});
      const viewport=page.getViewport({scale:1});
      const canvasW=Math.floor(viewport.width*2),canvasH=Math.floor(viewport.height*2);
      const pxX=Math.max(0,Math.min(Math.max(0,canvasW-1),Math.floor(input.region.rect.x*2)));
      const pxY=Math.max(0,Math.min(Math.max(0,canvasH-1),Math.floor(input.region.rect.y*2)));
      const cropRect={x:pxX/2,y:pxY/2,width:image.width/2,height:image.height/2};
      const traced=await vectorizeRasterImage(image,{method:'bradley',minLengthPx:4,rdpEpsilonPx:.75},signal);
      const widths=rasterStrokeWidths(image,traced,cropRect);
      traced.forEach((p,i)=>{
        const flat=pixelPolylineToPdfPoints(p,image.width,image.height,cropRect);
        const points=Array.from({length:flat.length/2},(_,j)=>({x:flat[j*2],y:flat[j*2+1]}));
        if(points.length>1)raster.push({id:'raster/'+i,points,graphicalWidthPt:widths[i]||undefined});
      });
    }catch(e){signal?.throwIfAborted();notes.push('Raster acquisition: '+String(e));}
  }
  signal?.throwIfAborted();
  return {input,paths,text,ocr,raster,imageXObjectCount:images,notes};
}
