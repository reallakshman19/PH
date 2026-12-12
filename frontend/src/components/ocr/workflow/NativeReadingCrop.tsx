import React from 'react';
import {captureDocumentMutationOwner,isDocumentMutationOwnerCurrent} from '@/core/session/mutationOwner';
import {loadPdfDocumentForOcrRasterizer,rasterizePdfPageForOcr} from '@/core/ocr/pdfPageRasterizer';
import {computeMarkdownZipCropScale,isPngByteHeader} from '@/core/ocr/export/ocrMarkdownZipExport';
import type {PdfRect} from '@/core/ocr/types';

export function NativeReadingCrop({pdfBytes,pageIndex,rect}:{pdfBytes:Uint8Array;pageIndex:number;rect:PdfRect}){
 const [preview,setPreview]=React.useState<{bytes:Uint8Array;page:number;rect:PdfRect;url?:string;message?:string}|null>(null);
 const active=preview?.bytes===pdfBytes&&preview.page===pageIndex&&preview.rect===rect?preview:null;
 React.useEffect(()=>{
  const controller=new AbortController(),owner=captureDocumentMutationOwner();
  let url:string|undefined;
  const current=()=>!controller.signal.aborted&&isDocumentMutationOwnerCurrent(owner);
  void (async()=>{
   let doc:Awaited<ReturnType<typeof loadPdfDocumentForOcrRasterizer>>|undefined;
   try{
    doc=await loadPdfDocumentForOcrRasterizer(pdfBytes);
    if(!current())return;
    const crop=await rasterizePdfPageForOcr({document:doc,pageIndex,region:rect,scale:computeMarkdownZipCropScale(rect),mimeType:'image/png',suppressAnnotations:true,signal:controller.signal});
    if(!current())return;
    if(!isPngByteHeader(crop.imageBytes))throw new Error('Source crop was not rendered as PNG.');
    url=URL.createObjectURL(new Blob([crop.imageBytes.slice()],{type:'image/png'}));
    setPreview({bytes:pdfBytes,page:pageIndex,rect,url});
   }catch(error){if(current())setPreview({bytes:pdfBytes,page:pageIndex,rect,message:'Visible crop unavailable: '+String(error)});}
   finally{await doc?.destroy?.().catch(()=>undefined);}
  })();
  return ()=>{controller.abort();if(url)URL.revokeObjectURL(url);};
 },[pdfBytes,pageIndex,rect]);
 return active?.url?<figure className="mt-2"><img className="max-h-52 max-w-full border bg-white object-contain" src={active.url} alt="Rendered visible source cell"/><figcaption>Visible source pixels only. If the reading cannot be established, leave the cell blank or enter a separately verified correction in Table Review.</figcaption></figure>:<p role="status">{active?.message??'Rendering visible source crop…'}</p>;
}
