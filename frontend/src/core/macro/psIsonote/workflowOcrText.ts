import type { PdfRasterizerDocumentLike } from '@/core/ocr/pdfPageRasterizer';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { TextLayerItem } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import {throwIfAborted} from '@/core/cancellation/operationCancellation';
import {mergeMixedOcrPage} from '@/core/ocr/ocrMixedPageResult';
import {resolveFindTagOcrOptions,type FindTagOcrOptions,type FindTagRecognitionMode} from './workflowFindTag';

export interface WorkflowFindOcrResult {items:TextLayerItem[];warnings:string[];complete:boolean;usedOcr:boolean}
/** Run-local, exact document revision and settings scoped cache. Never retain
 * rendered images or reuse partial/failed recognition across runs. */
export class WorkflowFindOcrCache {
  private readonly entries=new Map<string,WorkflowFindOcrResult>();
  private readonly sizes=new Map<string,number>();
  private bytes=0;
  private lease?:import('@/core/ocr/engines/tesseractRunLease').TesseractRunLease;
  private disposed=false;
  async registry(){
    if(this.disposed)throw Error('Workflow OCR cache disposed.');
    if(!this.lease){const {TesseractRunLease}=await import('@/core/ocr/engines/tesseractRunLease');if(this.disposed)throw Error('Workflow OCR cache disposed.');this.lease??=new TesseractRunLease();}
    return this.lease.registry;
  }
  async dispose(){this.disposed=true;this.entries.clear();this.sizes.clear();this.bytes=0;await this.lease?.dispose();}
  get(key:string){const value=this.entries.get(key);if(value){this.entries.delete(key);this.entries.set(key,value);}return value;}
  set(key:string,value:WorkflowFindOcrResult,maxPages:number,maxBytes=8_000_000){
    const size=2*key.length+value.items.reduce((sum,item)=>sum+128+2*(item.id.length+item.text.length),0)+value.warnings.reduce((sum,warning)=>sum+2*warning.length,0);
    if(this.disposed||!value.complete||!maxPages||!maxBytes||size>maxBytes)return;
    this.bytes-=this.sizes.get(key)??0;this.entries.delete(key);this.entries.set(key,value);this.sizes.set(key,size);this.bytes+=size;
    while(this.entries.size>maxPages||this.bytes>maxBytes){const oldest=this.entries.keys().next().value;if(oldest===undefined)break;this.bytes-=this.sizes.get(oldest)??0;this.sizes.delete(oldest);this.entries.delete(oldest);}
  }
}
/** Convert the four corners rather than assuming an unrotated display basis. */
export function workflowOcrWordRect(rect:{x:number;y:number;width:number;height:number},project:(x:number,y:number)=>number[]){
  const points=[project(rect.x,rect.y),project(rect.x+rect.width,rect.y),project(rect.x,rect.y+rect.height),project(rect.x+rect.width,rect.y+rect.height)];
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  const x=Math.min(...xs),y=Math.min(...ys),width=Math.max(...xs)-x,height=Math.max(...ys)-y;
  return [x,y,width,height].every(Number.isFinite)&&width>0&&height>0?{x,y,width,height}:undefined;
}
/** Native PDF positions are authoritative; suppress overlapping OCR duplicates
 * only, not repeated tags at distinct positions. Use spatial buckets for dense sheets. */
export function mergeWorkflowFindText(native:TextLayerItem[],ocr:TextLayerItem[]):TextLayerItem[]{
  const buckets=new Map<string,TextLayerItem[]>(),large:TextLayerItem[]=[];
  const keys=(r:TextLayerItem)=>{
    const x0=Math.floor(r.x/48),x1=Math.floor((r.x+r.width)/48),y0=Math.floor(r.y/48),y1=Math.floor((r.y+r.height)/48);
    if(![x0,x1,y0,y1].every(Number.isSafeInteger)||(x1-x0+1)*(y1-y0+1)>256)return [];
    const out:string[]=[];for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)out.push(x+':'+y);return out;
  };
  for(const item of native){const cells=keys(item);if(!cells.length)large.push(item);for(const key of cells){const bucket=buckets.get(key)??[];bucket.push(item);buckets.set(key,bucket);}}
  const normalize=(text:string)=>text.trim().toUpperCase().replace(/[‐‑‒–—−]/g,'-').replace(/\s+/g,'');
  return [...native,...ocr.filter(item=>{
    const cells=keys(item);
    const candidates=cells.length?new Set([...large,...cells.flatMap(key=>buckets.get(key)??[])]):native;
    return ![...candidates].some(n=>{
      const area=Math.max(0,Math.min(n.x+n.width,item.x+item.width)-Math.max(n.x,item.x))*Math.max(0,Math.min(n.y+n.height,item.y+item.height)-Math.max(n.y,item.y));
      const ratio=area/Math.max(0.001,item.width*item.height);
      return ratio>=0.8||(ratio>=0.45&&normalize(n.text).includes(normalize(item.text)));
    });
  })];
}
/** Use the production native/mixed rasterizer and OCR job runner. Native words
 * are excluded from the supplement, since Find already has native text items. */
export async function recognizeWorkflowFindPage(doc:PDFDocumentProxy,page:PDFPageProxy,documentFingerprint:string,signal?:AbortSignal,mode:FindTagRecognitionMode='auto',input:FindTagOcrOptions={},cache?:WorkflowFindOcrCache):Promise<WorkflowFindOcrResult>{
  const settings=resolveFindTagOcrOptions(input);
  const key=JSON.stringify([documentFingerprint,page.pageNumber,mode,settings]);
  throwIfAborted(signal,'Find and Tag OCR');
  const cached=settings.cachePages?cache?.get(key):undefined;if(cached)return cached;
  const [{rasterizePdfPageForOcr},{runOcrJob}]=await Promise.all([import('@/core/ocr/pdfPageRasterizer'),import('@/core/ocr/ocrJobRunner')]);
  let raster=await rasterizePdfPageForOcr({document:doc as unknown as PdfRasterizerDocumentLike,pageIndex:page.pageNumber-1,scale:settings.scale,maxCanvasPixels:settings.maxCanvasPixels,forceOcr:mode==='ocr',skipNativePageRaster:mode!=='ocr',suppressAnnotations:true,preprocessing:{mode:settings.cleanup},signal});
  const warnings=raster.diagnostics.filter(d=>d.level==='warning'||d.level==='error').map(d=>d.message);
  if(!raster.imageBytes.length&&raster.nativePageResult?.pageType==='bornDigital'){
    const result={items:[],warnings,complete:true,usedOcr:false};cache?.set(key,result,settings.cachePages,settings.cacheBytes);return result;
  }
  const viewport=page.getViewport({scale:1});
  const native=raster.nativePageResult;
  const mixed=native?.pageType==='mixed'&&mode!=='ocr';
  async function recognize(profile:NonNullable<FindTagOcrOptions['profile']>,recover=false,sourceRaster=raster,independent=false){
    throwIfAborted(signal,'Find OCR recognition');
    // Recovery explicitly bypasses native-page preflight and the mixed-page
    // merge; reconcile the independently recognized original pixels below.
    // Enable a real segmentation fallback even with the clean-scan profile.
    const result=await runOcrJob({id:'workflow-find:'+page.pageNumber+':'+profile+(recover?':recovery':'')+(sourceRaster.region?':'+JSON.stringify(sourceRaster.region):''),documentFingerprint,engineId:'tesseract-js',registry:!independent&&settings.reuseWorker&&cache?await cache.registry():undefined,fallbackEngineIds:[],requestedProfileId:profile,languageHints:settings.languages,forceOcr:mode==='ocr'||recover,recognition:recover?{multiPass:true}:undefined,pages:[sourceRaster],signal});
    throwIfAborted(signal,'Find OCR result');
    const raw=result.result.pages.find(p=>p.pageIndex===page.pageNumber-1);
    const recognized=recover&&mixed&&native?mergeMixedOcrPage(native,raw):raw;
    warnings.push(...result.result.diagnostics.filter(d=>d.level==='warning'||d.level==='error').map(d=>d.message));
    warnings.push(...(recognized?.diagnostics??[]).filter(d=>d.level==='warning'||d.level==='error').map(d=>d.message));
    let rejected=0;
    const items=(recognized?.words??[]).flatMap(word=>{
      if(word.source==='native-pdf'||recognized?.geometryProvenance!=='pdf-user-space-v2')return [];
      if(word.confidence<settings.minimumConfidence){rejected++;return [];}
      const rect=workflowOcrWordRect(word.bbox,(x,y)=>viewport.convertToViewportPoint(x,y));
      return word.text.trim()&&rect?[{id:sourceRaster.region?word.id+':'+JSON.stringify(sourceRaster.region):word.id,text:word.text,...rect,fontSize:rect.height}]:[];
    });
    if(rejected)warnings.push(rejected+' OCR word(s) below the configured confidence threshold.');
    return {items,complete:recognized?.geometryProvenance==='pdf-user-space-v2'&&(recognized.status==='success'||recognized.status==='complete')};
  }
  let result=await recognize(settings.profile);
  // Empty or incomplete supplements must not be mistaken for complete native
  // coverage. A masked raster can lose text; an unmasked raster can also fail
  // segmentation. Reuse unmasked pixels when possible, and force an independent
  // OCR attempt with alternate segmentation, retaining all usable occurrences.
  if(mixed&&(!result.items.length||!result.complete)){
    try{
      throwIfAborted(signal,'recover mixed OCR pixels');
      // Use measured image footprints, not guessed tag regions. A direct
      // crop avoids losing a small image during full-sheet segmentation.
      const regions=raster.paintedImageRegions??[];
      if(regions.length){
        let recoveredItems:TextLayerItem[]=[];
        let allComplete=true;
        for(const region of regions){
          throwIfAborted(signal,'recover mixed image region');
          try{
            const crop=await rasterizePdfPageForOcr({document:doc as unknown as PdfRasterizerDocumentLike,pageIndex:page.pageNumber-1,region,scale:settings.scale,maxCanvasPixels:settings.maxCanvasPixels,forceOcr:true,suppressAnnotations:true,preprocessing:{mode:settings.cleanup},signal});
            const recovered=await recognize(settings.profile,true,crop);
            recoveredItems=mergeWorkflowFindText(recoveredItems,recovered.items);
            allComplete&&=recovered.complete;
          }catch(error){throwIfAborted(signal,'recover mixed image region');allComplete=false;warnings.push('Image region recovery unavailable: '+String(error));}
        }
        result={items:mergeWorkflowFindText(result.items,recoveredItems),complete:allComplete&&recoveredItems.length>0};
        if(recoveredItems.length)warnings.push('Recovered raster text from verified painted-image regions.');
      }
      if(!result.complete&&native.diagnostics?.some(d=>d.code==='OCR_MIXED_IMAGE_REGIONS')){
        const whole=await rasterizePdfPageForOcr({document:doc as unknown as PdfRasterizerDocumentLike,pageIndex:page.pageNumber-1,scale:settings.scale,maxCanvasPixels:settings.maxCanvasPixels,forceOcr:true,suppressAnnotations:true,preprocessing:{mode:settings.cleanup},signal});
        raster={...whole,nativePageResult:native,embeddedTextLength:raster.embeddedTextLength};
      }
      if(!result.complete||!result.items.length){
        warnings.push('Empty or incomplete mixed OCR supplement; retried original page pixels with alternate segmentation.');
        const recovered=await recognize(settings.profile,true,raster,true);
        result={items:mergeWorkflowFindText(result.items,recovered.items),complete:recovered.complete||result.complete};
      }
    }catch(error){throwIfAborted(signal,'recover mixed OCR pixels');warnings.push('Mixed image recovery unavailable: '+String(error));}
  }
  if(settings.retry==='low-quality-scan'&&settings.profile!=='low-quality-scan'&&(!result.complete||!result.items.length)){
    warnings.push('Configured retry using low-quality scan profile.');
    try{const retry=await recognize('low-quality-scan',mixed);result={items:mergeWorkflowFindText(result.items,retry.items),complete:result.complete||retry.complete};}
    catch(error){throwIfAborted(signal,'Find OCR retry');warnings.push('OCR retry unavailable: '+String(error));}
  }
  // Preserve native text and avoid caching an unresolved mixed supplement.
  if(mixed&&!result.items.length){result.complete=false;warnings.push('No usable raster text recovered; native text retained. Image content may require manual review.');}
  const output={...result,warnings,usedOcr:true};
  cache?.set(key,output,settings.cachePages,settings.cacheBytes);return output;
}
