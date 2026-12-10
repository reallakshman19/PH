import { describe,expect,it } from 'vitest';
import { PDFDocument,StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { nativeEvidenceExecution as executor,getNativeExecutionSettings,setNativeExecutionSettings } from './nativeEvidenceExecution';
import { readNativeSourceScene } from './nativeSourceScene';
import { clearNativeEvidenceCache } from './nativeEvidenceCache';
import { projectSourceScene } from '../cad-geometry/sourceScene';

async function document(){
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
 for(let p=0;p<4;p++){
  const page=pdf.addPage([500,500]);
  page.drawText('PAGE '+(p+1),{x:10,y:480,size:10,font});
  for(let i=0;i<512;i++){
   const x=10+(i%32)*14,y=10+Math.floor(i/32)*28;
   page.drawLine({start:{x,y},end:{x:x+8,y:y+9},thickness:.5});
  }
 }
 return getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
}
const signal=()=>new AbortController().signal;
describe('native evidence scheduling on real PDF pages',()=>{
 it('prioritizes a promoted queued page; cancels only the abandoned queued consumer',async()=>{
  const doc=await document(),before=getNativeExecutionSettings();
  try{
   setNativeExecutionSettings({...before,concurrency:1});
   const pages=await Promise.all([1,2,3,4].map(n=>doc.getPage(n)));
   const order:number[]=[];
   const read=(n:number,priority:'interactive'|'background',s:AbortSignal)=>
    executor.read(pages[n-1],'test:operators',priority,async work=>{
      order.push(n);work.throwIfAborted();return pages[n-1].getOperatorList();
    },s);
   const first=read(1,'interactive',signal());
   const background=read(2,'background',signal());
   const queued=read(3,'background',signal());
   const promoted=read(3,'interactive',signal());
   const abort=new AbortController(),abandoned=read(4,'background',abort.signal);
   abort.abort();
   await expect(abandoned).rejects.toMatchObject({code:'OPERATION_CANCELLED'});
   const [, ,a,b]=await Promise.all([first,background,queued,promoted]);
   expect(a).toBe(b);expect(order).toEqual([1,3,2]);
   expect(executor.diagnostics()).toMatchObject({active:0,queued:0});
  }finally{setNativeExecutionSettings(before);await doc.destroy();}
 });
 it('keeps equivalent active scene work for a remaining subscriber',async()=>{
  const doc=await document();
  try{
   const page=await doc.getPage(1),a=new AbortController();
   const cancelled=readNativeSourceScene(page,undefined,undefined,a.signal);
   const retained=readNativeSourceScene(page,undefined,undefined,signal());
   a.abort();await expect(cancelled).rejects.toMatchObject({code:'OPERATION_CANCELLED'});
   expect((await retained).paths).toHaveLength(512);
  }finally{await doc.destroy();}
 });
 it('abandons the last subscriber and admits a fresh request without stale publication',async()=>{
  const doc=await document();
  try{
   clearNativeEvidenceCache();
   const page=await doc.getPage(1),a=new AbortController();
   const old=readNativeSourceScene(page,undefined,undefined,a.signal);
   a.abort();await expect(old).rejects.toMatchObject({code:'OPERATION_CANCELLED'});
   const fresh=await readNativeSourceScene(page,undefined,undefined,signal());
   expect(fresh.paths).toHaveLength(512);
   expect(executor.diagnostics()).toMatchObject({active:0,queued:0});
  }finally{await doc.destroy();}
 });
 it('matches independent linear crop selection for 40 regions and both policies',async()=>{
  const doc=await document();
  try{
   const source=await readNativeSourceScene(await doc.getPage(1),undefined,undefined,signal());
   expect(source.spatialIndex).toBeDefined();
   const linear={...source,spatialIndex:undefined};
   for(let i=0;i<40;i++)for(const policy of [undefined,'contained'] as const){
    const rect={x:(i*31)%400,y:(i*53)%400,width:90,height:90};
    expect(projectSourceScene(source,rect,policy)).toEqual(projectSourceScene(linear,rect,policy));
   }
  }finally{await doc.destroy();}
 });
});
