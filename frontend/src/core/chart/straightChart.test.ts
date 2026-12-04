import { describe,it,expect } from 'vitest';
import { reconstructStraightLines } from './straightChart';
import { detectPlot,type Pixels } from './rasterChart';
const image=():Pixels=>({width:438,height:272,data:new Uint8ClampedArray(438*272*4).fill(255)});
const paint=(p:Pixels,x:number,y:number,c=[0,0,0])=>{if(x>=0&&x<p.width&&y>=0&&y<p.height)p.data.set([...c,255],(y*p.width+x)*4);};
function fixture(lines:boolean){
 const p=image();
 for(let x=65;x<=405;x++)for(let k=0;k<6;k++)paint(p,x,Math.round(63+k*32-(x-65)*.005));
 for(let y=63;y<=223;y++)for(let k=0;k<6;k++)paint(p,65+k*68,y);
 if(lines)for(let k=0;k<5;k++)for(let x=65;x<=405;x++){const y=Math.round(133-k*27+.96*(x-65));if(y>63&&y<223){paint(p,x,y);paint(p,x,y+1);}}
 for(let y=52;y<=223;y++)paint(p,76,y,[232,177,183]);
 return p;
}
const plot={left:64.49375/437,right:405.506/437,top:62/271,bottom:222.4163/271};
describe('global straight-line mode',()=>{
 it('does not turn grid-only input into diagonal curves',()=>expect(reconstructStraightLines(fixture(false),plot)).toEqual([]));
 it('recovers five parallel diagonals despite grid and markup',()=>{const curves=reconstructStraightLines(fixture(true),plot);expect(curves).toHaveLength(5);expect(curves.every(c=>c.segments.every(s=>s.kind==='line'&&s.estimated))).toBe(true);});
 it('works with automatic plot discovery',()=>expect(detectPlot(fixture(true))).not.toBeNull());
});
