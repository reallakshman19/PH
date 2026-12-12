import {describe,it,expect} from 'vitest';
import {corroboratedNumericOperands,cloneNumericFractionEvidence,type RasterNumericFractionEvidence} from '../engines/numericFractionEvidence';
import {sourceMathLiteral} from '../../document-source/nativeMathProjection';
const readings={numerator:{text:'24',confidence:96},denominator:{text:'8',confidence:95}};
const review:RasterNumericFractionEvidence={lineId:'line',sourceText:'x=3',wordIds:['w'],rule:{x:10,y:30,width:25,height:2},numerator:{x:12,y:14,width:21,height:12},denominator:{x:18,y:35,width:10,height:12},readings,corroboration:{numerator:{text:'2 4',confidence:70},denominator:{text:'8',confidence:30}}};
describe('observed numeric fraction evidence',()=>{
 it('CF1 accepts matching measured digit sequences, not verification',()=>expect(corroboratedNumericOperands(review.readings,review.corroboration)).toEqual({numerator:'24',denominator:'8'}));
 it('CF2 differing digit and letter cannot authorize a replacement',()=>expect(corroboratedNumericOperands(readings,{...readings,denominator:{text:'B',confidence:98}})).toBeUndefined());
 it('CF3 weak primary and incomplete alternate remain raw readings',()=>{expect(corroboratedNumericOperands({...readings,denominator:{text:'8',confidence:20}},readings)).toBeUndefined();expect(corroboratedNumericOperands(readings,undefined)).toBeUndefined();});
 it('CF4 invalid geometry and duplicate word identity do not persist evidence',()=>{expect(cloneNumericFractionEvidence([{...review,wordIds:['w','w']}])).toEqual([]);expect(cloneNumericFractionEvidence([{...review,numerator:{...review.numerator,y:30}}])).toEqual([]);});
 it('CF5 exact raw source span survives in math projection, including empty unread region',()=>{const a={type:'fraction' as const,numerator:[{type:'text' as const,text:'24'}],denominator:[{type:'text' as const,text:'8'}]};expect(sourceMathLiteral(a)).toBe('24/8');expect(sourceMathLiteral({...a,observedSourceLiteral:'3'})).toBe('3');expect(sourceMathLiteral({...a,observedSourceLiteral:''})).toBe('');});
 it('GF1 archive clones nested evidence without aliasing',()=>{const c=cloneNumericFractionEvidence([review]);c[0].rule.x=99;c[0].readings.numerator.text='99';expect(review.rule.x).toBe(10);expect(review.readings.numerator.text).toBe('24');});
 it('GF2 missing, malformed and excessive optional records handled safely',()=>{expect(cloneNumericFractionEvidence(null)).toEqual([]);expect(cloneNumericFractionEvidence([{},null])).toEqual([]);expect(cloneNumericFractionEvidence([review,review,review])).toHaveLength(2);});
});
