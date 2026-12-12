import {describe,it,expect} from 'vitest';
import {projectRasterHeadings} from './rasterHeadingProjection';
import type {OcrPageResult,OcrAnyBlock,OcrWord,OcrLine} from '../types';
function page(){
 const words:OcrWord[]=[],lines:OcrLine[]=[],blocks:OcrAnyBlock[]=[];
 const add=(id:string,x:number,y:number,texts:string[],width:number)=>{
  const ids:string[]=[],lineIds:string[]=[];
  for(const [i,text] of texts.entries()){
   const lineId=id+'l'+i,box={x,y:842-y-i*13-10,width,height:10};
   const tokens=text.split(' '),wordIds=tokens.map((text,j)=>{const key=lineId+'w'+j;words.push({id:key,pageIndex:0,text,normalizedText:text.toLowerCase(),confidence:.9,bbox:{x:x+j*width/tokens.length,y:box.y,width:width/tokens.length*.8,height:10},lineId,blockId:id});return key;});
   lines.push({id:lineId,pageIndex:0,text,bbox:box,confidence:.9,wordIds,blockId:id});ids.push(...wordIds);lineIds.push(lineId);
  }
  blocks.push({id,type:'paragraph',text:texts.join(' '),rect:{x,y:842-y-(texts.length-1)*13-10,width,height:(texts.length-1)*13+10},wordIds:ids,lineIds});
 };
 const prose=['A measured source contains the original data','needed to understand the complete physical assembly','and the relationship with the other components.'];
 add('title',48,100,['2.1 Source geometry'],145);
 for(const x of [48,308])for(let i=0;i<3;i++)add('body'+x+i,x,124+i*100,prose,222);
 const p:OcrPageResult={pageIndex:0,pageNumber:1,status:'success',pageType:'scanned',geometryProvenance:'pdf-user-space-v2',width:595,height:842,viewportTransform:[1,0,0,-1,0,842],words,lines,blocks};return p;
}
const title=(p:OcrPageResult)=>projectRasterHeadings(p).blocks.find(b=>b.id==='title');
describe('source numbered raster heading semantics',()=>{
 it('CF1 a complete numbered title and following wrapped body form a native heading',()=>expect(title(page())?.type).toBe('heading'));
 it('CF2 changed literal is retained as ordinary text',()=>{const p=page();p.blocks[0].text='2.1 Changed value';expect(title(p)?.type).toBe('paragraph');});
 it('CF3 duplicate word ownership is ambiguous',()=>{const p=page();p.blocks.push({...p.blocks[0],id:'duplicate'});expect(title(p)?.type).toBe('paragraph');});
 it('CF4 figure overlap retains the reading',()=>{const p=page();p.sourceImageRegions=[p.blocks[0].rect];expect(title(p)?.type).toBe('paragraph');});
 it('CF5 no following paragraph cannot imply a heading',()=>{const p=page();p.blocks=p.blocks.filter(b=>b.id!=='body480');expect(title(p)?.type).toBe('paragraph');});
 it('GF1 immutable source and literal',()=>{const p=page(),before=JSON.stringify(p);expect(title(p)?.text).toBe('2.1 Source geometry');expect(JSON.stringify(p)).toBe(before);});
 it('GF2 mixed or unpositioned page retains existing projection',()=>{const p=page();expect(title({...p,pageType:'mixed'})?.type).toBe('paragraph');expect(title({...p,viewportTransform:undefined})?.type).toBe('paragraph');});
});
