import { describe, expect, it } from 'vitest';
import { sameRasterSource, isCurrentRaster, type PageRasterIdentity } from '../pageRasterContinuity';

const doc = {};
const current: PageRasterIdentity = { doc, documentKey: 'revision-1', pageNumber: 6, scale: 1 };
describe('source-scoped raster continuity', () => {
  it('never retains pixels across a changed revision', () => {
    expect(sameRasterSource(current, {...current, documentKey:'revision-2'})).toBe(false);
  });
  it('never retains pixels across a new document proxy even with equal keys', () => {
    expect(sameRasterSource(current, {...current, doc:{}})).toBe(false);
  });
  it('never retains pixels for another physical page', () => {
    expect(sameRasterSource(current, {...current, pageNumber:7})).toBe(false);
  });
  it('allows same-source visual continuity while distinguishing exact zoom', () => {
    for(const scale of [.25,.5,1,1.25,2,4]) {
      expect(sameRasterSource(current,{...current,scale})).toBe(true);
      expect(isCurrentRaster(current,{...current,scale})).toBe(scale===1);
    }
  });
  it('does not claim a current raster on cold mount or closed document', () => {
    expect(sameRasterSource(null,current)).toBe(false);
    expect(isCurrentRaster(current,{...current,doc:null})).toBe(false);
  });
});
