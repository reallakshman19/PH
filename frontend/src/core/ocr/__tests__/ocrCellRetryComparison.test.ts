import {describe,it,expect} from 'vitest';
import {recordCellRetryObservation,type CellRetryObservation} from '../ocrCellRetryComparison';
const observation=(segmentation:string,text?:string,engine='tesseract-js'):CellRetryObservation=>({engine,segmentation,text});
describe('explicit retry comparison',()=>{
 it('CF1 retains competing signed and zero-prefixed literals',()=>expect(recordCellRetryObservation([observation('block','−001.50')],observation('line','001.50'))).toEqual([observation('block','−001.50'),observation('line','001.50')]));
 it('CF2 one latest result per engine and mode',()=>expect(recordCellRetryObservation([observation('block','A'),observation('line','B')],observation('block','C'))).toEqual([observation('block','C'),observation('line','B')]));
 it('CF3 no reading is not a confirmed blank',()=>expect(recordCellRetryObservation([],observation('line','  '))).toEqual([observation('line',undefined)]));
 it('CF4 distinct engines retain provenance',()=>expect(recordCellRetryObservation([observation('block','A')],observation('block','B','paddle'))).toHaveLength(2));
 it('CF5 identical readings in different modes remain separate evidence',()=>expect(recordCellRetryObservation([observation('block','A')],observation('line','A'))).toHaveLength(2));
 it('GF1 inputs and original literal spacing are unchanged',()=>{const old=[observation('block',' A  B ')],next=observation('line','−01');const before=JSON.stringify([old,next]);expect(recordCellRetryObservation(old,next)[0].text).toBe(' A  B ');expect(JSON.stringify([old,next])).toBe(before);});
 it('GF2 retry with no reading does not discard other mode results',()=>expect(recordCellRetryObservation([observation('block','A'),observation('line','B')],observation('block'))).toEqual([observation('block'),observation('line','B')]));
});
