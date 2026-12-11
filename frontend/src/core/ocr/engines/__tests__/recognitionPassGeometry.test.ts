import {describe,it,expect} from 'vitest';
import {hasSeparatedRecognitionLanes as lanes,preservesRecognitionEvidence as keep} from '../recognitionPassGeometry';
const w=(text:string,x=20,y=20)=>({text,bbox:{x0:x,y0:y,x1:x+30,y1:y+10}});
describe('segmentation source evidence',()=>{
 it('CF preserves signs and leading zeros at the same location',()=>{expect(keep([w('−12.50')],[w('12.50')])).toBe(false);expect(keep([w('001')],[w('01')])).toBe(false);});
 it('CF rejects swapped values and missing source rows',()=>{expect(keep([w('001.5'),w('−12.50',120)],[w('−12.50'),w('001.5',120)])).toBe(false);expect(keep([w('TAG'),w('VALVE',20,70)],[w('TAG')])).toBe(false);});
 it('CF refuses ambiguous duplicate owners or unlocated literal replacement',()=>{expect(keep([w('TAG')],[w('TAG'),w('TAG')])).toBe(false);expect(keep([{text:'Ø50'}],[w('050')])).toBe(false);});
 it('GF recovers additive rows with preserved readings and permits same-position prose correction',()=>{expect(keep([w('TAG'),w('001',120)],[w('TAG'),w('001',120),w('PUMP',20,70)])).toBe(true);expect(keep([w('Pip')],[w('Pipe')])).toBe(true);});
 it('GF requires separate corroborating physical bands',()=>{expect(lanes([w('TAG'),w('001',120),w('PUMP',20,70),w('002',120,70)])).toBe(true);expect(lanes([w('TAG'),w('001',120)])).toBe(false);});
});
