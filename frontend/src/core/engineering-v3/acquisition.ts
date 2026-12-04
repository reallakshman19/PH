import type {PDFPageProxy} from 'pdfjs-dist';
import type {AffineMatrix2D} from '../cad-geometry/types';
import type {OcrPageResult} from '../ocr/types';
import {PdfRendererAdapter} from '../../adapters/pdf-renderer/PdfRendererAdapter';
import {contentFromOcrPage} from '../engineering-canvas/ocrCanvasBridge';
import {vectorizeRasterImage} from '../raster-vectorize/rasterVectorizeClient';
import {pixelPolylineToPdfPoints} from '../raster-vectorize/pixelToPdfCoords';
import type {AcquiredRegion,RegionInput,RegionProfile,RasterTrace} from './contracts';

/** Read-only acquisition. OCR is supplied by its existing caller; never mutate its store. */
export async function acquireRegion(page:PDFPageProxy,input:RegionInput,profile:RegionProfile,ocrPage?:OcrPageResult,signal?:AbortSignal):Promise<AcquiredRegion>{
  const notes:string[]=[],raster:RasterTrace[]=[];
  let paths:AcquiredRegion['paths']=[],text:AcquiredRegion['text']=[],ocr:AcquiredRegion['ocr']=[];
  let images=0;
  if(profile.source!=='raster'){
    try{
      const result=await PdfRendererAdapter.extractPageVectors(page,{regionRect:input.region.rect,includeTextAnchors:true,includeLayers:profile.layers?[...profile.layers]:undefined,minSegmentLength:0},signal);
      paths=result.geometry.paths;text=result.textAnchors;images=result.imageXObjectCount;
    }catch(e){signal?.throwIfAborted();notes.push('Native acquisition: '+String(e));}
  }
  if(ocrPage&&ocrPage.pageNumber===input.region.pageNumber){
    try{ocr=contentFromOcrPage(ocrPage,input.documentId,page.getViewport({scale:1}).transform as AffineMatrix2D,input.region.rect);}
    catch(e){notes.push('OCR projection: '+String(e));}
  }
  if(profile.source==='raster'||profile.source==='hybrid'||(profile.source==='auto'&&(images>0||!paths.length))){
    try{
      const image=await PdfRendererAdapter.rasterizePageRegion(page,{scale:2,regionRect:input.region.rect,signal,includeNativeAnnotations:false});
      const traced=await vectorizeRasterImage(image,{method:'bradley',minLengthPx:4,rdpEpsilonPx:.75},signal);
      traced.forEach((p,i)=>{
        const flat=pixelPolylineToPdfPoints(p,image.width,image.height,input.region.rect);
        const points=Array.from({length:flat.length/2},(_,j)=>({x:flat[j*2],y:flat[j*2+1]}));
        if(points.length>1)raster.push({id:'raster/'+i,points});
      });
    }catch(e){signal?.throwIfAborted();notes.push('Raster acquisition: '+String(e));}
  }
  signal?.throwIfAborted();
  return {input,paths,text,ocr,raster,notes};
}
