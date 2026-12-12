import {describe,it,expect} from 'vitest';
import {connectedRuleFrames,reconcileConnectedRuleFrames} from '../connectedRuleFrames';
import {reconstructTable} from '../../../../../packages/table-pro/src/reconstruction';
const cap=8_000_000;
function printed(kind:'complete'|'missing-edge'|'broken-divider'|'blank'|'two'='complete'){
 const width=600,height=440,pixels=new Uint8Array(width*height).fill(255);
 function grid(x0:number,y0:number){
  for(let r=0;r<=6;r++)for(let y=y0+r*30;y<y0+r*30+2;y++)pixels.fill(0,y*width+x0,y*width+x0+242);
  for(let c=0;c<=4;c++)for(let y=y0+(c===0||c===4?0:30);y<=y0+181;y++){
   if((kind==='missing-edge'&&c===0&&y<y0+90)||(kind==='broken-divider'&&c===2&&y>=y0+55&&y<y0+72))continue;
   pixels.fill(0,y*width+x0+c*60,y*width+x0+c*60+2);
  }
 }
 if(kind!=='blank')grid(30,15);
 if(kind==='two')grid(310,230);
 return {width,height,pixels};
}
const frames=(kind:Parameters<typeof printed>[0])=>connectedRuleFrames(printed(kind),cap);
describe('connected ink physical frames',()=>{
 it('CF1 reconstructs all 21 masters including merged header',()=>{
  const [f]=frames('complete');expect(f).toBeDefined();
  const r=reconstructTable({...f,mode:'ruled',tolerance:1.6,tokens:[]});
  expect(r.xBoundaries).toHaveLength(5);expect(r.yBoundaries).toHaveLength(7);
  expect(Object.keys(r.table.cells)).toHaveLength(21);
  expect(Object.values(r.table.cells).filter(c=>c.colSpan===4)).toHaveLength(1);
 });
 it('CF2 missing outer edge cannot establish the original full frame',()=>expect(frames('missing-edge').some(f=>f.region.height>170)).toBe(false));
 it('CF3 an ambiguous internal edge does not create guessed topology',()=>expect(frames('broken-divider').some(f=>f.region.height>170)).toBe(false));
 it('CF4 separate frames remain separate',()=>expect(frames('two')).toHaveLength(2));
 it('CF5 replaces only enclosed incomplete frames, not crossing competitors',()=>{
  const [f]=frames('complete');const partial={...f,region:{...f.region,y:f.region.y+30,height:f.region.height-30}};
  expect(reconcileConnectedRuleFrames([partial],[f],2).components).toEqual([f]);
  const crossing={...f,region:{...f.region,x:f.region.x+30}};
  expect(reconcileConnectedRuleFrames([crossing],[f],2).components).toEqual([crossing]);
 });
 it('GF1 blank source and invalid bound return no physical frames',()=>{expect(frames('blank')).toEqual([]);expect(connectedRuleFrames(printed(),1)).toEqual([]);});
 it('GF2 original source bytes and established full frame preserved',()=>{const r=printed(),before=r.pixels.slice(),f=connectedRuleFrames(r,cap);expect(r.pixels).toEqual(before);expect(reconcileConnectedRuleFrames(f,f,2).recovered).toBe(0);});
});
