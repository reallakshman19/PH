import {describe,it,expect} from 'vitest';
import {hasSeparatedRecognitionLanes as lanes,preservesRecognitionEvidence as keep,chooseRuleRecoveryReading as recover} from '../recognitionPassGeometry';
const w=(text:string,x=20,y=20)=>({text,bbox:{x0:x,y0:y,x1:x+30,y1:y+10}});
describe('segmentation source evidence',()=>{
 it('CF preserves signs and leading zeros at the same location',()=>{expect(keep([w('−12.50')],[w('12.50')])).toBe(false);expect(keep([w('001')],[w('01')])).toBe(false);});
 it('CF rejects swapped values and missing source rows',()=>{expect(keep([w('001.5'),w('−12.50',120)],[w('−12.50'),w('001.5',120)])).toBe(false);expect(keep([w('TAG'),w('VALVE',20,70)],[w('TAG')])).toBe(false);});
 it('CF refuses ambiguous duplicate owners or unlocated literal replacement',()=>{expect(keep([w('TAG')],[w('TAG'),w('TAG')])).toBe(false);expect(keep([{text:'Ø50'}],[w('050')])).toBe(false);});
 it('GF recovers additive rows with preserved readings and permits same-position prose correction',()=>{expect(keep([w('TAG'),w('001',120)],[w('TAG'),w('001',120),w('PUMP',20,70)])).toBe(true);expect(keep([w('Pip')],[w('Pipe')])).toBe(true);});
 it('GF requires separate corroborating physical bands',()=>{expect(lanes([w('TAG'),w('001',120),w('PUMP',20,70),w('002',120,70)])).toBe(true);expect(lanes([w('TAG'),w('001',120)])).toBe(false);});
});

describe('additive printed rule recovery',()=>{
 it('CF retains source signed value even if a cleaner pass adds other words',()=>expect(recover([w('−12.50')],[w('12.50'),w('TAG',120)],50,95)).toBe(false));
 it('CF rejects unlocated or duplicated additional evidence',()=>{expect(recover([w('TAG')],[w('TAG'),{text:'200'}],50,95)).toBe(false);expect(recover([w('TAG')],[w('TAG'),w('200',120),w('200',120)],50,95)).toBe(false);});
 it('CF rejects a missing primary physical reading despite increased confidence',()=>expect(recover([w('TAG'),w('200',120)],[w('TAG'),w('300',220),w('400',320)],40,99)).toBe(false));
 it('GF accepts measured additive reading with original intact',()=>expect(recover([w('TAG')],[w('TAG'),w('200',120)],80,80)).toBe(true));
 it('GF retains primary if a cleaned read has no additional word or poor evidence',()=>{expect(recover([w('TAG')],[w('TAG')],60,99)).toBe(false);expect(recover([w('TAG')],[w('TAG'),w('200',120)],90,1)).toBe(false);});
});
