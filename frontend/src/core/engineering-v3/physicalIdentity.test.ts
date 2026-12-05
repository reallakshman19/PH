import {describe,it,expect} from 'vitest';
import {deduplicatePhysicalItems,type QuantityItem} from './quantities';
const pipe=(id:string,lengthMm?:number,physicalId?:string):QuantityItem=>({id,kind:'pipe',routeIds:[id],count:1,attributes:{lineTag:'L-100',physicalId,outsideDiameterMm:100,wallThicknessMm:5},lengthMm});
describe('Project quantities across views',()=>{
  it('does not merge pipes merely because they share a line tag',()=>{
    const s=deduplicatePhysicalItems([pipe('a',1000),pipe('b',1000)]);
    expect(s.knownPipeLengthMm).toBe(2000);expect(s.items).toHaveLength(2);
  });
  it('counts a shared physical component once and fills missing data',()=>{
    const s=deduplicatePhysicalItems([pipe('iso',3000,'P-1'),pipe('plan',undefined,'P-1')]);
    expect(s.items).toHaveLength(1);expect(s.mergedViewCount).toBe(1);
    expect(s.knownPipeLengthMm).toBe(3000);
    expect(s.items[0].metalVolumeMm3).toBeCloseTo(Math.PI*5*95*3000);
  });
  it('keeps contradictory lengths unspecified rather than double counting',()=>{
    const s=deduplicatePhysicalItems([pipe('a',1000,'P-1'),pipe('b',2000,'P-1')]);
    expect(s.items).toHaveLength(1);expect(s.items[0].lengthMm).toBeUndefined();
    expect(s.identityNotes).toHaveLength(1);
  });
  it('does not merge incompatible component kinds',()=>{
    const s=deduplicatePhysicalItems([pipe('a',1000,'P-1'),{...pipe('b',undefined,'P-1'),kind:'valve'}]);
    expect(s.items).toHaveLength(2);expect(s.identityNotes).toHaveLength(1);
  });
});
