import type { OcrEnginePageInput } from '../engines/ocrEngineContract';
import type { OcrAffineTransform } from '../types';
import { rgbaToGrayscale } from './ocrImagePreprocessor';
import { visitOcrInkComponents } from './ocrInkComponents';
import {estimateRegionalScanOrientation} from './regionalScanOrientation';
import {estimateScanBoundaryMap} from './scanBoundaryMap';
import {resampleScanBoundary} from './scanBoundaryResampler';

// Resolve ordinary printed glyphs before the connected-component filter.
const ANALYSIS_MAX_SIDE = 1600;
const MAX_ANGLE = 15;
const MIN_ANGLE = 1.25;
const MIN_PROJECTION_GAIN = 1.18;

export function estimateOcrDeskewAngle(
  gray: Uint8Array,
  width: number,
  height: number,
): number {
  const samples = collectTextInk(gray, width, height);
  const regional=estimateRegionalScanOrientation(samples,width,height);
  if(regional.kind==='uniform')return regional.angle;
  if(regional.kind==='nonuniform'||regional.kind==='straight')return 0;
  // Keep the established sparse-text path only when regional evidence is
  // genuinely insufficient, not when different regions disagree.
  return estimateSparseDeskewAngle(samples,width,height);
}

function estimateSparseDeskewAngle(samples:readonly number[],width:number,height:number):number {
  if (samples.length < 200) return 0;

  const rows = new Uint32Array(height);
  const centerX = width / 2;
  const centerY = height / 2;
  const projectionScore = (degrees: number) => {
    const angle = degrees * Math.PI / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    rows.fill(0);
    for (const index of samples) {
      const x = index % width;
      const y = Math.floor(index / width);
      const row = Math.round((y - centerY) * cos - (x - centerX) * sin + centerY);
      if (row >= 0 && row < height) rows[row] += 1;
    }

    let score = 0;
    for (let row = 1; row < height; row += 1) {
      score += (rows[row] - rows[row - 1]) ** 2;
    }
    return score;
  };

  const straightScore = projectionScore(0);
  let bestAngle = 0;
  let bestScore = straightScore;
  const consider = (angle: number) => {
    if (Math.abs(angle) > MAX_ANGLE) return;
    const score = projectionScore(angle);
    if (score > bestScore) {
      bestAngle = angle;
      bestScore = score;
    }
  };
  for (let angle = -MAX_ANGLE; angle <= MAX_ANGLE; angle += 1) consider(angle);
  const coarseAngle = bestAngle;
  for (let step = -3; step <= 3; step += 1) consider(coarseAngle + step / 4);

  return Math.abs(bestAngle) >= MIN_ANGLE && bestScore >= straightScore * MIN_PROJECTION_GAIN
    ? bestAngle
    : 0;
}

function collectTextInk(gray: Uint8Array, width: number, height: number): number[] {
  const left = Math.floor(width * 0.10);
  const right = Math.ceil(width * 0.93);
  const top = Math.floor(height * 0.12);
  const bottom = Math.ceil(height * 0.88);
  const dark = new Uint8Array(width * height);
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const index = y * width + x;
      dark[index] = gray[index] < 120 ? 1 : 0;
    }
  }

  const samples: number[] = [];
  visitOcrInkComponents(dark, width, height, (bounds, component, size) => {
    const glyphWidth = bounds.right - bounds.left;
    const glyphHeight = bounds.bottom - bounds.top;
    if (size < 7 || glyphWidth < 3 || glyphWidth > 30 || glyphHeight < 3 || glyphHeight > 24) return;
    for (let point = 0; point < size; point += 2) samples.push(component[point]);
  });
  return samples;
}

export function getOcrDeskewGeometry(
  width: number,
  height: number,
  degrees: number,
  pixelToPdf: OcrAffineTransform,
) {
  const angle = degrees * Math.PI / 180;
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);
  const skewWidth = width * Math.abs(cos) + height * Math.abs(sin);
  const skewHeight = width * Math.abs(sin) + height * Math.abs(cos);
  // Fit the rotated image into the pixel budget of the input. Keep all four corners.
  const maxScale = Math.min(1, Math.sqrt(width * height / (skewWidth * skewHeight)));
  const rasterWidth = Math.max(1, Math.floor(skewWidth * maxScale));
  const rasterHeight = Math.max(1, Math.floor(skewHeight * maxScale));
  const scale = Math.min(rasterWidth / skewWidth, rasterHeight / skewHeight);
  const shiftX = -Math.min(0, sin * height) * scale;
  const shiftY = -Math.min(0, -sin * width) * scale;
  const a = cos * scale;
  const b = -sin * scale;
  const c = sin * scale;
  const d = cos * scale;
  const [pa, pb, pc, pd, pe, pf] = pixelToPdf;
  const inverseA = cos / scale;
  const inverseB = sin / scale;
  const inverseC = -sin / scale;
  const inverseD = cos / scale;
  const inverseE = -inverseA * shiftX - inverseC * shiftY;
  const inverseF = -inverseB * shiftX - inverseD * shiftY;
  const pixelToPdfTransform: OcrAffineTransform = [
    pa * inverseA + pc * inverseB,
    pb * inverseA + pd * inverseB,
    pa * inverseC + pc * inverseD,
    pb * inverseC + pd * inverseD,
    pa * inverseE + pc * inverseF + pe,
    pb * inverseE + pd * inverseF + pf,
  ];

  return {
    width: rasterWidth,
    height: rasterHeight,
    imageTransform: [a, b, c, d, shiftX, shiftY] as const,
    pixelToPdfTransform,
  };
}

export async function deskewOcrPage(
  page: OcrEnginePageInput,
  signal?: AbortSignal,
): Promise<OcrEnginePageInput> {
  if (!page.pixelToPdfTransform || page.region || typeof window !== 'undefined'
    || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return page;

  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(new Blob([page.imageBytes.slice().buffer]));
    signal?.throwIfAborted();
    const scale = Math.min(1, ANALYSIS_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);
    if (width < 100 || height < 100) return page;
    const sampleCanvas = new OffscreenCanvas(width, height);
    const sampleContext = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!sampleContext) return page;
    sampleContext.fillStyle = '#fff';
    sampleContext.fillRect(0, 0, width, height);
    sampleContext.drawImage(bitmap, 0, 0, width, height);
    const rgba = sampleContext.getImageData(0, 0, width, height).data;
    const gray=rgbaToGrayscale(rgba,width,height);
    const samples=collectTextInk(gray,width,height);
    const regional=estimateRegionalScanOrientation(samples,width,height);
    if(regional.kind==='nonuniform'&&page.nativePageResult?.pageType!=='mixed'){
      const map=estimateScanBoundaryMap(gray,width,height);
      if(map){
        const canvas=new OffscreenCanvas(bitmap.width,bitmap.height),ctx=canvas.getContext('2d',{willReadFrequently:true});
        if(ctx){ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0);
          const image=ctx.getImageData(0,0,canvas.width,canvas.height);
          image.data.set(resampleScanBoundary(image.data,canvas.width,canvas.height,map,signal));ctx.putImageData(image,0,0);
          const blob=await canvas.convertToBlob({type:'image/png'});signal?.throwIfAborted();
          return {...page,imageBytes:new Uint8Array(await blob.arrayBuffer()),rasterWidth:canvas.width,rasterHeight:canvas.height,scanBoundaryCorrection:{map,width:canvas.width,height:canvas.height,pixelToPdf:page.pixelToPdfTransform},scanOrientationWarning:'Measured page-boundary correction applied; residual perspective or book curvature may remain.'};
        }
      }
    }
    if(regional.kind==='nonuniform')return {...page,scanOrientationWarning:'Local text orientations disagree; global deskew was not applied. Perspective or curved-page correction may be needed. OCR continues on the original raster.'};
    const angle=regional.kind==='uniform'?regional.angle:regional.kind==='straight'?0:estimateSparseDeskewAngle(samples,width,height);
    if (!angle) return page;

    const geometry = getOcrDeskewGeometry(bitmap.width, bitmap.height, angle, page.pixelToPdfTransform);
    const canvas = new OffscreenCanvas(geometry.width, geometry.height);
    const context = canvas.getContext('2d');
    if (!context) return page;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.setTransform(...geometry.imageTransform);
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    bitmap = undefined;
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    signal?.throwIfAborted();
    return {
      ...page,
      imageBytes: new Uint8Array(await blob.arrayBuffer()),
      rasterWidth: canvas.width,
      rasterHeight: canvas.height,
      pixelToPdfTransform: geometry.pixelToPdfTransform,
    };
  } catch {
    signal?.throwIfAborted();
    return page;
  } finally {
    bitmap?.close();
  }
}
