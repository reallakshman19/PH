import {describe,it,expect} from 'vitest';
import {nativeTableRuns} from './nativeTableRuns';
import {joinNativeFigureCaptionLines} from './nativeProseLayout';
import type {OcrAnyBlock,OcrAffineTransform} from '../ocr/types';
const transform:OcrAffineTransform=[1,0,0,-1,0,842];
const item=(str:string,width:number)=>({str,width,transform:[12,0,0,12,150,453]});
const caption:OcrAnyBlock={id:'c',type:'caption',text:'Figure 1. A block on a rough horizontal',rect:{x:315.4,y:498.289,width:224.568,height:9},wordIds:['w1'],lineIds:['l1'],nativeFontSizePt:9,nativeTextRuns:[{text:'Figure 1. A block on a rough horizontal',fontSizePt:9}]};
const tail:OcrAnyBlock={id:'t',type:'paragraph',text:'surface.',rect:{x:413.4,y:487.139,width:28.683,height:9},wordIds:['w2'],lineIds:['l2'],nativeFontSizePt:9,nativeTextRuns:[{text:'surface.',fontSizePt:9}]};
describe('native zero-advance glyph and wrapped figure evidence',()=>{
 it('CF1 measured zero-advance combining glyph is retained without a fabricated width',()=>{const [run]=nativeTableRuns([item('⃗',0)],0);expect(run.text).toBe('⃗');expect(run.bbox.width).toBe(0);expect(run.nativeRun.advance).toBe(0);});
 it('CF2 zero-width ordinary text and invalid widths remain unmeasured',()=>expect(nativeTableRuns([item('A',0),item('B',NaN),item('⃗',-1)],0)).toEqual([]));
 it('CF3 original source ordinal and combining literal remain intact',()=>expect(nativeTableRuns([item('F',7),item(' ⃗',0)],1).map(r=>[r.id,r.text])).toEqual([['native-run-1-0','F'],['native-run-1-1','⃗']]));
 it('CF4 wrapped centered caption retains both source line and word owners',()=>{const [b]=joinNativeFigureCaptionLines([caption,tail],transform);expect(b.text).toBe(caption.text+' '+tail.text);expect(b.wordIds).toEqual(['w1','w2']);expect(b.lineIds).toEqual(['l1','l2']);});
 it('CF5 other column, distant line or complete caption cannot be consumed',()=>{for(const b of [{...tail,rect:{...tail.rect,x:48}},{...tail,rect:{...tail.rect,y:400}},{...tail,nativeFontSizePt:14}])expect(joinNativeFigureCaptionLines([caption,b],transform)).toHaveLength(2);expect(joinNativeFigureCaptionLines([{...caption,text:'Figure 1. Complete.'},tail],transform)).toHaveLength(2);});
 it('GF1 caption/source inputs remain immutable',()=>{const before=JSON.stringify([caption,tail]);joinNativeFigureCaptionLines([caption,tail],transform);expect(JSON.stringify([caption,tail])).toBe(before);});
 it('GF2 ordinary positive width native runs unchanged',()=>{const [run]=nativeTableRuns([item('Text',20)],0);expect(run.bbox.width).toBe(20);expect(run.text).toBe('Text');});
});
