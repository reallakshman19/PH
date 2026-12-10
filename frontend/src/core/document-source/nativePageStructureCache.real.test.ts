import {describe,it,expect} from 'vitest';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {readNativePageStructure} from './nativePageStructure';
import {clearNativeEvidenceCache,getNativeEvidenceDiagnostics,getNativeEvidenceBudget} from './nativeEvidenceCache';
async function fixture(text:string){
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
 pdf.addPage([500,600]).drawText(text,{font,x:40,y:500,size:12});
 return getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
}
describe('real immutable native reconstructed-page reuse',()=>{
 it('reuses a hot page within existing budget, isolates documents and caller mutation, observes cancellation',async()=>{
  clearNativeEvidenceCache();const [a,b]=await Promise.all([fixture('ALPHA 127'),fixture('BRAVO 921')]);
  try{
   const p=await a.getPage(1),signal=new AbortController().signal;
   const first=(await readNativePageStructure(p,a,signal))!,original=JSON.stringify(first),before=getNativeEvidenceDiagnostics();
   first.blocks[0].text='changed consumer copy';
   const second=(await readNativePageStructure(p,a,signal))!,after=getNativeEvidenceDiagnostics();
   expect(JSON.stringify(second)).toBe(original);expect(after.hits-before.hits).toBeGreaterThan(0);
   expect(after.entries).toBeLessThanOrEqual(getNativeEvidenceBudget().maxEntries);
   expect((await readNativePageStructure(await b.getPage(1),b,signal))!.blocks[0].text).toBe('BRAVO 921');
   const controller=new AbortController();controller.abort();
   await expect(readNativePageStructure(p,a,controller.signal)).rejects.toBeDefined();
   expect((await readNativePageStructure(p,a,signal))!.blocks[0].text).toBe('ALPHA 127');
  }finally{await a.destroy();await b.destroy();clearNativeEvidenceCache();}
 });
});
