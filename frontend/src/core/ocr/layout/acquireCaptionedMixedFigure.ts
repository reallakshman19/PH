import type {OcrPageResult} from '../types';
import type {RasterizedPdfPage} from '../pdfPageRasterizer';
import {invertAffineMatrix} from '../../cad-geometry/matrix';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {throwIfAborted} from '../../cancellation/operationCancellation';
import {planCaptionedMixedPage} from './captionedMixedPage';
import {measureCaptionedRaster} from './captionedRasterMeasurement';

type FigurePlan=NonNullable<ReturnType<typeof planCaptionedMixedPage>>;

/** Confirm a caption band against actual unmodified page pixels. The
 * original page and all readings stay in the OCR store. If paint cannot be
 * reconciled, retain the previous export path with an advisory. */
export async function acquireCaptionedMixedFigure(page:OcrPageResult,plan:FigurePlan,raster:RasterizedPdfPage,signal?:AbortSignal){
 const transform=raster.pixelToPdfTransform,inverse=transform?invertAffineMatrix([...transform]):undefined;
 if(!transform||!inverse||typeof OffscreenCanvas==='undefined'||typeof createImageBitmap==='undefined')return;
 const scale=Math.sqrt(Math.abs(inverse[0]*inverse[3]-inverse[1]*inverse[2]));
 let bitmap:ImageBitmap|undefined,canvas:OffscreenCanvas|undefined;
 try{
  throwIfAborted(signal,'measure mixed source figure');
  bitmap=await createImageBitmap(new Blob([new Uint8Array(raster.imageBytes)]));
  if(bitmap.width!==raster.rasterWidth||bitmap.height!==raster.rasterHeight)return;
  canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
  const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)return;
  ctx.fillStyle='#fff';ctx.fillRect(0,0,bitmap.width,bitmap.height);
  ctx.drawImage(bitmap,0,0);
  const masks=page.blocks.filter(b=>!plan.ownedBlockIds.has(b.id)).map(b=>{
   const r=projectRectWithAffineTransform(b.rect,inverse);
   const size=b.nativeFontSizePt??Math.min(b.rect.width,b.rect.height);
   const pad=.35*size*scale;
   return {x:r.x-pad,y:r.y-pad,width:r.width+2*pad,height:r.height+2*pad};
  });
  const measured=measureCaptionedRaster(ctx.getImageData(0,0,bitmap.width,bitmap.height).data,bitmap.width,bitmap.height,
    projectRectWithAffineTransform(plan.rect,inverse),masks,scale);
  throwIfAborted(signal,'publish mixed source figure');
  if(!measured)return;
  return {...plan,rect:projectRectWithAffineTransform(measured.rect,transform),residualInkPixels:measured.residualInkPixels};
 }finally{bitmap?.close();if(canvas)canvas.width=canvas.height=0;}
}
