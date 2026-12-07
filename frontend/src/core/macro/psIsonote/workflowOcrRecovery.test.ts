import {beforeEach,describe,expect,it,vi} from 'vitest';
import type {PDFDocumentProxy,PDFPageProxy} from 'pdfjs-dist';
import {recognizeWorkflowFindPage} from './workflowOcrText';
const {rasterize,run}=vi.hoisted(()=>({rasterize:vi.fn(),run:vi.fn()}));
vi.mock('@/core/ocr/pdfPageRasterizer',()=>({rasterizePdfPageForOcr:rasterize}));
vi.mock('@/core/ocr/ocrJobRunner',()=>({runOcrJob:run}));
const doc={} as PDFDocumentProxy;
const page={pageNumber:1,getViewport:()=>({convertToViewportPoint:(x:number,y:number)=>[x,y]})} as unknown as PDFPageProxy;
const box={x:10,y:20,width:30,height:10};
const nativeWord={id:'native',text:'VALVE',bbox:box,source:'native-pdf',confidence:1};
const native={pageIndex:0,pageType:'mixed',status:'success',geometryProvenance:'pdf-user-space-v2',words:[nativeWord],lines:[],blocks:[],diagnostics:[]};
const scanned={id:'scan',text:'ACTUATOR',bbox:{...box,x:100},confidence:0.9};
const full={pageIndex:0,geometryProvenance:'pdf-user-space-v2',status:'success',words:[{...nativeWord,source:undefined},scanned],lines:[],blocks:[],diagnostics:[]};
const packet=(p:unknown)=>({result:{pages:[p],diagnostics:[]}});
beforeEach(()=>{rasterize.mockReset();run.mockReset();});
describe('mixed workflow OCR recovery',()=>{
  it('skips verified text-only pages in auto mode without starting OCR',async()=>{
    rasterize.mockResolvedValue({imageBytes:new Uint8Array(),nativePageResult:{...native,pageType:'bornDigital'},diagnostics:[]});
    const result=await recognizeWorkflowFindPage(doc,page,'a',undefined,'auto');
    expect(result).toMatchObject({usedOcr:false,complete:true});
    expect(rasterize).toHaveBeenCalledWith(expect.objectContaining({skipNativePageRaster:true,forceOcr:false}));
    expect(run).not.toHaveBeenCalled();
  });
  it('recovers an empty unmasked supplement using forced alternate segmentation and reconciles native duplicates',async()=>{
    rasterize.mockResolvedValue({imageBytes:new Uint8Array([1]),nativePageResult:native,diagnostics:[]});
    run.mockResolvedValueOnce(packet({...native,status:'partial'})).mockResolvedValueOnce(packet(full));
    const result=await recognizeWorkflowFindPage(doc,page,'b',undefined,'mixed',{profile:'clean-scan',reuseWorker:false});
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1][0]).toMatchObject({forceOcr:true,recognition:{multiPass:true}});
    expect(rasterize).toHaveBeenCalledTimes(1);
    expect(result.items.map(x=>x.text)).toEqual(['ACTUATOR']);
    expect(result.complete).toBe(true);
  });
  it('rerenders original pixels when a mask yielded no usable text',async()=>{
    rasterize.mockResolvedValueOnce({imageBytes:new Uint8Array([1]),nativePageResult:{...native,diagnostics:[{code:'OCR_MIXED_IMAGE_REGIONS',level:'info',message:'mask'}]},diagnostics:[]})
      .mockResolvedValueOnce({imageBytes:new Uint8Array([2]),diagnostics:[]});
    run.mockResolvedValueOnce(packet({...native,status:'partial'})).mockResolvedValueOnce(packet(full));
    const result=await recognizeWorkflowFindPage(doc,page,'c',undefined,'mixed',{reuseWorker:false});
    expect(rasterize.mock.calls[1][0]).toMatchObject({forceOcr:true});
    expect(run.mock.calls[1][0].pages[0].imageBytes).toEqual(new Uint8Array([2]));
    expect(result.items.map(x=>x.text)).toEqual(['ACTUATOR']);
  });
  it('does not mark a native-only OCR recovery as complete on mixed content',async()=>{
    rasterize.mockResolvedValue({imageBytes:new Uint8Array([1]),nativePageResult:native,diagnostics:[]});
    run.mockResolvedValueOnce(packet({...native,status:'partial'})).mockResolvedValueOnce(packet({...full,words:[{...nativeWord,source:undefined}]}));
    const result=await recognizeWorkflowFindPage(doc,page,'d',undefined,'mixed',{reuseWorker:false});
    expect(result.items).toEqual([]);
    expect(result.complete).toBe(false);
    expect(result.warnings.join(' ')).toContain('No usable raster text recovered');
  });
});
