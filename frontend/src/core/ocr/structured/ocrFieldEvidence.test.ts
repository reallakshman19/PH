import { describe, expect, it } from 'vitest';
import { compareFieldReads, hasPossibleMissingPoint } from './ocrFieldEvidence';

const s = (text: string) => ({ text, confidence: 90 });
describe('field rereads are review evidence, not verification', () => {
  it('allows whitespace in a separate unit but does not discard digits, case, signs, or exponents', () => {
    expect(compareFieldReads(s('6.2 h'), s('6.2h')).outcome).toBe('agreement');
    for (const [a,b] of [['6.2h','62h'],['-6.2 h','6.2 h'],['6.2 kPa','6.2 KPA'],['m²','m2'],['-6','−6'],['6 2','62']]) {
      expect(compareFieldReads(s(a),s(b)).outcome).toBe('different');
    }
    expect(compareFieldReads(s('62 h'),s('62 h'),true).outcome).toBe('punctuation-review');
    expect(compareFieldReads(s('one')).outcome).toBe('single');
    expect(compareFieldReads().outcome).toBe('unread');
  });
  it('distinguishes small baseline ink from a clean integer or an overhead blemish', () => {
    const w = 60, h = 32;
    const gray = new Uint8Array(w*h).fill(245);
    const paint = (x:number,y:number,n:number,k:number,t:number) => {
      for(let yy=y; yy<y+k; yy++) gray.fill(t, yy*w+x, yy*w+x+n);
    };
    paint(5,5,11,22,42);
    paint(24,5,12,22,42);
    expect(hasPossibleMissingPoint(gray,w,h)).toBe(false);
    paint(18,6,3,3,98);
    expect(hasPossibleMissingPoint(gray,w,h)).toBe(false);
    paint(18,25,4,2,103);
    expect(hasPossibleMissingPoint(gray,w,h)).toBe(true);
  });
});
