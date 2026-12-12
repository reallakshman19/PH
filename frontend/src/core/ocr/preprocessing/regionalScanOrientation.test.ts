import {describe,it,expect} from 'vitest';
import {summarizeScanOrientation,estimateRegionalScanOrientation,type ScanOrientationBand} from './regionalScanOrientation';
const band=(angle:number,gain=1.8,points=1000):ScanOrientationBand=>({angle,gain,points});
describe('regional scan orientation evidence',()=>{
 // Measured local estimates on the public PHY-R12 v2 scans. These
 // exercise the decision logic, while the actual pixels are replayed
 // independently through the complete estimator.
 it('CF1 mild coherent flatbed rotation is corrected',()=>{const r=summarizeScanOrientation([band(-.75),band(-.75),band(-.75),band(-.75),band(-.75),band(-.75)]);expect(r.kind).toBe('uniform');expect(r.angle).toBe(-.75);});
 it('CF2 photocopy variation has a bounded shared angle',()=>expect(summarizeScanOrientation([-1.5,-1.375,-1.5,-1.5,-1.25,-1.375].map(a=>band(a))).angle).toBeCloseTo(-1.375));
 it('CF3 phone perspective disagreement is not flattened into an angle',()=>expect(summarizeScanOrientation([-1.5,-2.125,0,0,.875,1.25].map(a=>band(a,a===0?1:1.8))).kind).toBe('nonuniform'));
 it('CF4 curved binding yields nonuniform evidence',()=>expect(summarizeScanOrientation([1.125,7.125,.625,5,.625,2.25].map(a=>band(a))).kind).toBe('nonuniform'));
 it('CF5 sparse and invalid evidence cannot invent regional agreement',()=>{expect(summarizeScanOrientation([band(5),band(5),band(5,1.8,12)]).kind).toBe('insufficient');expect(estimateRegionalScanOrientation([1,2,3],0,0).kind).toBe('insufficient');});
 it('GF1 clean text remains unrotated',()=>expect(summarizeScanOrientation(Array.from({length:6},()=>band(0,1))).kind).toBe('straight'));
 it('GF2 evidence is not mutated',()=>{const b=[band(-.75),band(-.75),band(-.75)],before=JSON.stringify(b);summarizeScanOrientation(b);expect(JSON.stringify(b)).toBe(before);});
});
