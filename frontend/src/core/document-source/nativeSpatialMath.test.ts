import {describe,it,expect} from 'vitest';
import {projectNativeMathGroups} from './nativeMathGroups';
import {projectCompoundVectorMarks} from './nativeCompoundVectorProjection';
import type {OcrPageResult,OcrWord,OcrAnyBlock,NativeOcrTextRun} from '../ocr/types';
import type {SourceScene,SourceScenePath} from '../cad-geometry/sourceScene';
import type {ExistingTextSourceGlyph} from '../existing-text/pageSpaceTextWalker';
// Physical source coordinates measured from the public authored PHY-B01
// benchmark. Tests exercise production geometry without mocking its parser.
type Reading=[string,number,number,number,number];
const width=595.303937007874,height=841.889763779528;
function page():OcrPageResult{return {pageIndex:1,pageNumber:2,width,height,status:'success',geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,height],blocks:[],words:[],lines:[]};}
function add(p:OcrPageResult,id:string,text:string,rs:Reading[],runs:NativeOcrTextRun[]):OcrAnyBlock{
 const words:OcrWord[]=rs.map(([text,x,y,width,height],i)=>({id:id+'-'+i,pageIndex:1,text,normalizedText:text,confidence:1,source:'native-pdf',blockId:id,lineId:id+':line',bbox:{x,y,width,height}}));
 const x=Math.min(...words.map(w=>w.bbox.x)),y=Math.min(...words.map(w=>w.bbox.y));
 const rect={x,y,width:Math.max(...words.map(w=>w.bbox.x+w.bbox.width))-x,height:Math.max(...words.map(w=>w.bbox.y+w.bbox.height))-y};
 const block:OcrAnyBlock={id,type:'paragraph',text,rect,source:'native-pdf',wordIds:words.map(w=>w.id),lineIds:[id+':line'],nativeTextRuns:runs};
 p.words!.push(...words);p.lines!.push({id:id+':line',source:'native-pdf',pageIndex:1,blockId:id,wordIds:block.wordIds!,bbox:rect,text,confidence:1,nativeBaseline:{origin:[rs[0][1],rs[0][2]],axis:[1,0]}});
 p.blocks.push(block);return block;
}
const run=(text:string,fontSizePt=12,fontFamily='Liberation Serif'):NativeOcrTextRun=>({text,fontSizePt,fontFamily});
function fractionFixture(){
 const p=page();
 add(p,'num','mg sin θ',[['mg',128.069,346.839,14.625,12],['sin',144.403,346.839,13.978,12],['θ',160.137,346.839,5.886,12]],[run('mg sin θ')]);
 add(p,'left','a=',[['a',110.337,339.989,5.994,12],['=',116.831,339.989,9.518,12]],[run('a'),run('=',12,'OpenSymbol')]);
 add(p,'right','=g sin θ (6)',[['=',167.929,339.989,9.518,12],['g',178.368,339.989,5.994,12],['sin',186.01,339.989,13.978,12],['θ',201.744,339.989,5.886,12],['(6)',214.95,339.439,10.449,9]],[run('=',12,'OpenSymbol'),run('g sin θ '),run('(6)',9)]);
 add(p,'den','m',[['m',142.804,331.739,8.655,12]],[run('m')]);
 const x=127.2699966,y=498.2507562,w=39.75901,h=.6000061;
 const points=[{x,y:y+h},{x:x+w,y:y+h},{x:x+w,y},{x,y}];
 const path:SourceScenePath={id:'rule',paintingOp:'fill-even-odd',fillColor:'#000000',strokeWidth:.1,bounds:{x,y,width:w,height:h},subpaths:[{points,isClosed:true,operations:[{type:'move',point:points[0]},...points.slice(1).map(point=>({type:'line' as const,point})),{type:'close'}]}]};
 const scene:SourceScene={pageNumber:2,width,height,region:{x:0,y:0,width,height},paths:[path],outside:0,imageOps:0,clipOps:0,layers:[]};
 return {p,scene};
}
describe('painted fraction source grouping',()=>{
 it('CF1 groups measured numerator, denominator and surrounding equation exactly once',()=>{const {p,scene}=fractionFixture(),r=projectNativeMathGroups(p,scene);expect(r.ruleIds).toEqual(['rule']);expect(r.projections.get('left')?.text).toBe('a=mgsinθ/m=gsinθ (6)');expect(r.page.blocks).toHaveLength(1);expect(r.page.words?.map(w=>w.id)).toEqual(p.words?.map(w=>w.id));});
 it('CF2 no painted rule leaves all fragments editable and independent',()=>{const {p}=fractionFixture();expect(projectNativeMathGroups(p).projections.size).toBe(0);});
 it('CF3 white or invisible rule does not create a fraction',()=>{const {p,scene}=fractionFixture();scene.paths[0].fillAlpha=0;expect(projectNativeMathGroups(p,scene).ruleIds).toEqual([]);delete scene.paths[0].fillAlpha;scene.paths[0].fillColor='#ffffff';expect(projectNativeMathGroups(p,scene).ruleIds).toEqual([]);});
 it('CF4 competing duplicate rules do not double consume source records',()=>{const {p,scene}=fractionFixture();scene.paths.push({...scene.paths[0],id:'other-rule'});expect(projectNativeMathGroups(p,scene).projections.size).toBe(0);});
 it('CF5 stale or multiply owned reading is not grouped',()=>{const {p,scene}=fractionFixture();p.blocks.push({...p.blocks[0],id:'duplicate'});expect(projectNativeMathGroups(p,scene).projections.size).toBe(0);});
 it('GF1 source records and painted geometry remain immutable',()=>{const {p,scene}=fractionFixture(),before=JSON.stringify([p,scene]);projectNativeMathGroups(p,scene);expect(JSON.stringify([p,scene])).toBe(before);});
 it('GF2 foreign physical page or missing transform leaves existing layout',()=>{const {p,scene}=fractionFixture();scene.pageNumber=1;expect(projectNativeMathGroups(p,scene).projections.size).toBe(0);scene.pageNumber=2;delete p.viewportTransform;expect(projectNativeMathGroups(p,scene).projections.size).toBe(0);});
});
function compoundFixture(){
 const p=page();
 add(p,'eq','=⃗F Δt',[['=⃗',315.4,419.889,9.528,12],['F Δt',325.95,419.889,20.68,12]],[run('=⃗',12,'OpenSymbol'),run('F Δt')]);
 const glyphs:ExistingTextSourceGlyph[]=[
  {text:'=',widthPt:9.528,sourceId:'0:983:0',renderMatrix:[12,0,0,12,315.4,419.889]},
  {text:'⃗',widthPt:7.519,sourceId:'0:991:0',renderMatrix:[14.6,0,0,12,325.6,422.289]},
  {text:'F',widthPt:7.32,sourceId:'0:999:0',renderMatrix:[12,0,0,12,325.95,419.889]},
 ];
 return {p,glyphs};
}
describe('compound glyph origin custody',()=>{
 it('CF1 unique measured arrow origin associates with the witnessed base',()=>{const {p,glyphs}=compoundFixture(),r=projectCompoundVectorMarks(p,glyphs);expect(r.repairs).toBe(1);expect(r.page.blocks[0].text).toBe('=F⃗ Δt');expect(r.page.words).toBe(p.words);});
 it('CF2 no source glyph evidence preserves editable literal',()=>{const {p}=compoundFixture();expect(projectCompoundVectorMarks(p,[]).repairs).toBe(0);});
 it('CF3 competing base at the same origin remains ambiguous',()=>{const {p,glyphs}=compoundFixture();glyphs.push({...glyphs[2],sourceId:'other-base',text:'G'});expect(projectCompoundVectorMarks(p,glyphs).repairs).toBe(0);});
 it('CF4 displaced arrow does not attach by adjacency',()=>{const {p,glyphs}=compoundFixture();glyphs[1]={...glyphs[1],renderMatrix:[14.6,0,0,12,315.4,422.289]};expect(projectCompoundVectorMarks(p,glyphs).repairs).toBe(0);});
 it('CF5 current correction or stale ownership prevents reinterpretation',()=>{const {p,glyphs}=compoundFixture();p.words![1].text='G Δt';expect(projectCompoundVectorMarks(p,glyphs).repairs).toBe(0);});
 it('GF1 original source and glyph records unchanged',()=>{const {p,glyphs}=compoundFixture(),before=JSON.stringify([p,glyphs]);projectCompoundVectorMarks(p,glyphs);expect(JSON.stringify([p,glyphs])).toBe(before);});
 it('GF2 nonnative and transform-free data retain established reading',()=>{const {p,glyphs}=compoundFixture();p.blocks[0].source='raster';expect(projectCompoundVectorMarks(p,glyphs).repairs).toBe(0);});
});
