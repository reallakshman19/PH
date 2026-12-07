import {describe,it,expect,vi} from 'vitest';
import {TesseractRunLease} from './tesseractRunLease';
import {getOcrProfile} from '../ocrProfiles';
describe('workflow Tesseract worker lease',()=>{
  it('owns one worker across independent page jobs and retires it on disposal',async()=>{
    const terminate=vi.fn(async()=>{}),recognize=vi.fn(async()=>({data:{text:'',words:[]}}));
    const factory=vi.fn(async()=>({recognize,terminate,setParameters:async()=>{}}));
    const lease=new TesseractRunLease(factory);
    const engine=lease.registry.getEngine('tesseract-js')!;
    try{
      const profile={...getOcrProfile('clean-scan'),languageHints:['eng'],deskew:false,multiPass:false};
      const page={pageIndex:0,width:20,height:20,imageBytes:new Uint8Array([1]),rasterWidth:20,rasterHeight:20};
      await engine.recognize({documentFingerprint:'source',pages:[page],profile});
      await engine.recognize({documentFingerprint:'source',pages:[{...page,pageIndex:1}],profile});
      expect(factory).toHaveBeenCalledTimes(1);expect(recognize).toHaveBeenCalledTimes(2);
      expect(terminate).not.toHaveBeenCalled();
    }finally{await lease.dispose();}
    expect(terminate).toHaveBeenCalledTimes(1);
  });
});
