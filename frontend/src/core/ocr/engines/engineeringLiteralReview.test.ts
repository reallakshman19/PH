import {describe,it,expect} from 'vitest';
import {correctEngineeringText} from './engineeringDictionary';
import {engineeringLiteralReview} from './engineeringLiteralReview';
import {tesseractDataToOcrPageResult} from './tesseractJsEngine';
const literals=['012.50','O25','Ø168.3 mm','ΔT = 12.5 °C','ΔP = 0.035 kPa','−0.35 kPa','+23.25 MPa','±0.05 mm','m/s²','GM/r²','0.0040 MPa','PS-0017'];
describe('engineering literal preservation after recognition',()=>{
 it('CF1: preserves twelve source literals through selected engineering lexicon',()=>{
  for(const literal of literals)expect(correctEngineeringText(literal)).toBe(literal);
 });
 it('CF2: preserves canonical glyphs through actual production text/geometry adapter',()=>{
  const readings=['m/s²','GM/r²','H₂O','−0.35','±0.05','ΔP','Ø168.3','012.50'];
  const words=readings.map((text,i)=>({text,confidence:94,bbox:{x0:20+i*40,y0:10,x1:55+i*40,y1:25}}));
  const out=tesseractDataToOcrPageResult({data:{text:readings.join(' '),words},page:{pageIndex:0,width:500,height:600,imageBytes:new Uint8Array(),pixelToPdfTransform:[1,0,0,-1,0,600]},language:'eng',detectTables:false,reviewEngineeringLiterals:true});
  expect(out.words?.map(w=>w.text)).toEqual(readings);
  expect(out.words?.map(w=>w.bbox.x)).toEqual(words.map(w=>w.bbox.x0));
  expect(out.status).toBe('success');
 });
 it('CF3: uncertain characters retain the exact text and physical owner, with review alternatives only',()=>{
  const readings=['012.50','O25','—0.35','+£0.05','AT','AP','m/s?'];
  const words=readings.map((text,i)=>({id:'w'+i,pageIndex:0,text,normalizedText:text.toLowerCase(),confidence:.94,bbox:{x:i*20,y:10,width:10,height:10}}));
  const snapshot=JSON.stringify(words);
  const review=engineeringLiteralReview(words,0);
  expect(review.map(d=>d.targetId)).toEqual(words.map(w=>w.id));expect(review.every(d=>d.level==='warning')).toBe(true);
  expect(JSON.stringify(words)).toBe(snapshot);expect(review[0].message).toContain('Ø12.50');
 });
 it('GF1: unambiguous signed values and original engineering symbols are not changed or flagged',()=>{
  const readings=['-12.50','+23.25','0.0040','Ø168.3','ΔP','±0.05','m/s²','PS-0017'];
  const words=readings.map((text,i)=>({id:'w'+i,pageIndex:0,text,normalizedText:text.toLowerCase(),confidence:.94,bbox:{x:i*20,y:10,width:10,height:10}}));
  expect(engineeringLiteralReview(words,0)).toEqual([]);expect(readings.map(correctEngineeringText)).toEqual(readings);
 });
 it('GF2: preserves existing configurable unit lexicon and retains separate mathematical syntax',()=>{
  expect(correctEngineeringText('VALVE 10 8AR')).toBe('VALVE 10 BAR');
  expect(correctEngineeringText('TOLERANCE +-0.05')).toBe('TOLERANCE +-0.05');
  expect(correctEngineeringText('REV =/0.05')).toBe('REV =/0.05');
 });
});

 describe('tag character custody',()=>{
 const w=(text:string,id='w',pageIndex=0)=>({id,pageIndex,text,normalizedText:text,confidence:.99,bbox:{x:1,y:2,width:30,height:12}});
 it('CF: actual recurring POO1 error is advisory, not substituted',()=>{const a=w('POO1');expect(engineeringLiteralReview([a],0)[0]).toMatchObject({targetId:'w',level:'warning'});expect(engineeringLiteralReview([a],0)[0].message).toContain('P001');expect(a.text).toBe('POO1');});
 it('CF: foreign physical page cannot own a literal review',()=>expect(engineeringLiteralReview([w('POO1','foreign',1)],0)).toEqual([]));
 it('CF: duplicate word identity cannot select an arbitrary owner',()=>expect(engineeringLiteralReview([w('POO1'),w('P0O1')],0)).toEqual([]));
 it('GF: exact normal tag, prose acronym and signed number remain unchanged',()=>expect(engineeringLiteralReview([w('P001','a'),w('FOOD','b'),w('-12.5','c')],0)).toEqual([]));
 it('GF: distinct repeated tag placements retain individual review owners',()=>expect(engineeringLiteralReview([w('POO1','a'),w('P0O1','b')],0).map(d=>d.targetId)).toEqual(['a','b']));
 });
