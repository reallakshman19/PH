import { describe,expect,it,vi } from 'vitest';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { REGION_BATCH_MAX_ITEMS, REGION_BATCH_MAX_PREVIEW_BYTES, runGuidedRegionBatch, summarizeGuidedPreview, type GuidedBatchRow } from '../guidedRegionBatch';
import type { GuidedRegionOcrResult } from '../guidedRegionOcr';

function region(id:string):SourceRegion {
  return {id,name:id,pageNumber:1,rect:{x:0,y:0,width:100,height:100},lines:'unknown',scale:'unknown',view:'unknown'};
}
const sample:GuidedRegionOcrResult={kind:'text',mode:'ocr',incomplete:false,sourceImage:new Uint8Array([1,2]),width:20,height:20,
  nativeWords:[],words:[{id:'token',pageIndex:0,text:'18.5',normalizedText:'18.5',confidence:.98,bbox:{x:5,y:5,width:10,height:10}}]};

describe('guided OCR batch review',()=>{
  it('processes selected rows sequentially and continues after a failed crop',async()=>{
    const order:string[]=[];
    const current=new AbortController();
    const rows=await runGuidedRegionBatch({regions:['A','B','C'].map(region),signal:current.signal,isCurrent:()=>true,onUpdate:()=>{},
      read:async item=>{
        order.push(item.id);
        if(item.id==='B')throw Error('Unreadable crop');
        return sample;
      }});
    expect(order).toEqual(['A','B','C']);
    expect(rows.map(item=>item.status)).toEqual(['ready','failed','ready']);
    expect(rows[1].detail).toBe('Unreadable crop');
    expect(summarizeGuidedPreview(sample)).toMatchObject({flagged:1,needsReview:true});
  });

  it('flags equations for manual review even when every text fragment looks certain',()=>{
    const equation:GuidedRegionOcrResult={...sample,
      words:[{...sample.words[0],text:'F',normalizedText:'f'}],
      processing:{content:'equation',cleanup:'none',recognizerId:'tesseract-js',width:20,height:20},
    };
    expect(summarizeGuidedPreview(equation)).toEqual({flagged:0,needsReview:true,detail:'Equation needs LaTeX review'});
  });

  it('cancels the active read and remaining rows, retains completed previews and rejects late results',async()=>{
    const controller=new AbortController();
    let release:((r:GuidedRegionOcrResult)=>void)|undefined;
    let last:readonly GuidedBatchRow[]=[];
    const read=vi.fn(async(item:SourceRegion)=>{
      if(item.id==='A')return sample;
      return new Promise<GuidedRegionOcrResult>(resolve=>{release=resolve;});
    });
    const batch=runGuidedRegionBatch({regions:['A','B','C'].map(region),signal:controller.signal,isCurrent:()=>true,read,onUpdate:rows=>{last=rows;}});
    await vi.waitFor(()=>expect(release).toBeDefined());
    controller.abort();
    const rows=await batch;
    expect(rows.map(r=>r.status)).toEqual(['ready','cancelled','cancelled']);
    expect(rows[0].result).toBe(sample);
    release?.(sample);
    await Promise.resolve();
    expect(last).toEqual(rows);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('drops completed results if the source changes and enforces run and preview budgets',async()=>{
    const controller=new AbortController();
    let current=true;
    const rows=await runGuidedRegionBatch({regions:['A','B'].map(region),signal:controller.signal,isCurrent:()=>current,
      onUpdate:()=>{},read:async item=>{if(item.id==='B')current=false;return sample;}});
    expect(rows.map(r=>r.status)).toEqual(['stale','stale']);
    expect(rows.every(r=>!r.result)).toBe(true);
    const large={...sample,sourceImage:new Uint8Array(REGION_BATCH_MAX_PREVIEW_BYTES+1)};
    const budget=await runGuidedRegionBatch({regions:[region('A')],signal:controller.signal,isCurrent:()=>true,
      onUpdate:()=>{},read:async()=>large});
    expect(budget[0].detail).toMatch(/memory limit/);
    await expect(runGuidedRegionBatch({regions:Array.from({length:REGION_BATCH_MAX_ITEMS+1},(_,i)=>region(String(i))),
      signal:controller.signal,isCurrent:()=>true,onUpdate:()=>{},read:async()=>sample}))
      .rejects.toThrow(/different source regions/);
  });
});
