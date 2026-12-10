import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { reuseIdenticalHistoryBytes } from '../historyPdfContinuity';

describe('same-revision history renderer continuity', () => {
  async function fixture() {
    const doc=await PDFDocument.create();
    doc.addPage([612,792]).drawText('Actual PDF history source');
    const bytes=await doc.save();
    return {bytes,documentKey:'revision-A',revisionId:'revision-A'};
  }
  it('retains exact active bytes after separately materialized history readback', async()=>{
    const active=await fixture(), target={...active,bytes:active.bytes.slice()};
    expect(reuseIdenticalHistoryBytes(active,target)).toBe(active.bytes);
  });
  it('does not retain bytes across a different revision, document, or absent key',async()=>{
    const active=await fixture();
    for(const changed of [{documentKey:'other'},{revisionId:'other'},{documentKey:null}]){
      const target={...active,...changed,bytes:active.bytes.slice()};
      expect(reuseIdenticalHistoryBytes(active,target)).toBe(target.bytes);
    }
  });
  it('does not conceal equal-length corrupted stored bytes',async()=>{
    const active=await fixture(), bytes=active.bytes.slice();
    bytes[bytes.length-2]^=1;
    expect(reuseIdenticalHistoryBytes(active,{...active,bytes})).toBe(bytes);
  });
  it('does not reuse a different valid PDF output',async()=>{
    const active=await fixture(), doc=await PDFDocument.load(active.bytes);
    doc.addPage([420,640]);
    const bytes=await doc.save();
    expect(reuseIdenticalHistoryBytes(active,{...active,bytes})).toBe(bytes);
  });
  it('handles legacy inline backing and a missing active buffer',async()=>{
    const fixtureState=await fixture(), active={...fixtureState,revisionId:null};
    const target={...active,bytes:active.bytes.slice()};
    expect(reuseIdenticalHistoryBytes(active,target)).toBe(active.bytes);
    expect(reuseIdenticalHistoryBytes({...active,bytes:null},target)).toBe(target.bytes);
  });
});
