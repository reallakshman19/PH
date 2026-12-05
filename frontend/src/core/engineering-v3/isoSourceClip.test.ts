import {describe,expect,it} from 'vitest';
import {PDFDocument,clip,closePath,endPath,lineTo,moveTo,rectangle,setLineWidth,stroke} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist';
import type {CadHarvestedPath,CadPathClip,CadPathSubpath,Point2D} from '../cad-geometry/types';
import {acquireRegion} from './acquisition';
import {extractPieces,sourceClipMayAffectPath} from './geometry';
import {profileForRegion,type AcquiredRegion} from './contracts';
import {reconstructRegion} from './reconstruct';
import {selectPipeStrokeFamily} from './network';
import {buildRouteGraph} from './routeGraph';

const p=(x:number,y:number):Point2D=>({x,y});
function polygon(points:Point2D[],closed=true):CadPathSubpath{
  return {points,isClosed:closed,operations:[{type:'move',point:points[0]},
    ...points.slice(1).map(point=>({type:'line' as const,point})),...(closed?[{type:'close' as const}]:[])]};
}
function rect(left:number,top:number,right:number,bottom:number,rule:CadPathClip['rule']='nonzero'):CadPathClip{
  return {rule,subpaths:[polygon([p(left,top),p(right,top),p(right,bottom),p(left,bottom)])]};
}
const scene=(paths:CadHarvestedPath[]):AcquiredRegion=>({input:{documentId:'synthetic',revision:'r',region:{
  id:'iso',name:'ISO',pageNumber:1,view:'isometric',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:300,height:300},
}},paths,text:[],ocr:[],raster:[],notes:[]});
function line(id:string,a:Point2D,b:Point2D,width=2.159,clips:CadPathClip[]=[rect(0,0,300,300)]):CadHarvestedPath{
  return {id,paintingOp:'stroke',strokeWidth:width,strokeColor:'#000000',clips,subpaths:[polygon([a,b],false)]};
}
describe('dimension-driven ISO pen families with real drawing gaps',()=>{
  const heavy=[
    line('plot-A',p(35,68),p(95,68+60/Math.sqrt(3)),2.1),
    line('plot-B',p(104,108),p(104,169),2.1),
    line('plot-C',p(114,175),p(176,175-62/Math.sqrt(3)),2.1),
    line('plot-D',p(184,135),p(220,135-36/Math.sqrt(3)),2.1),
  ];
  const thin=Array.from({length:38},(_,i)=>line('draft-'+i,p(15+i*6,221),p(20+i*6,231),.3));
  const dimension=line('dimension-line',p(131,109),p(131,168),.3);
  const input=scene([...heavy,...thin,dimension]);
  const profile={...profileForRegion(input.input.region),scale:'dimension-driven' as const,representation:'mixed' as const};
  it('recovers a separated stroke family without turning drafting lines or symbol gaps into pipes',()=>{
    const result=reconstructRegion(input,profile);
    expect(result.routes.map(r=>r.sourceIntervals?.[0]?.pathId).sort()).toEqual(['plot-A','plot-B','plot-C','plot-D']);
    expect(result.remainingPathIds).toContain('dimension-line');
    expect(result.notes).toContainEqual(expect.stringContaining('separated isometric-axis heavy-stroke'));
    expect(buildRouteGraph(result.routes).nodes).toHaveLength(8);
    expect(reconstructRegion(input,{...profile,strokeFocus:'all'}).routes.some(r=>r.sourceIntervals?.some(x=>x.pathId==='dimension-line'))).toBe(true);
  });
  it('counts a chorded elbow as one plotted source instead of many short pen samples',()=>{
    const points=Array.from({length:10},(_,i)=>{
      const a=i*Math.PI/18;
      return p(70+10*Math.cos(a),192+10*Math.sin(a));
    });
    const elbow=line('segmented-elbow',points[0],points[1],2.1);
    elbow.subpaths=[polygon(points,false)];
    const plotted=scene([...heavy,elbow,...thin,dimension]);
    const pieces=extractPieces(plotted,profile);
    expect(pieces.filter(piece=>piece.pathId==='segmented-elbow')).toHaveLength(9);
    expect(selectPipeStrokeFamily(pieces,profile)?.basis).toBe('separated-iso');
    expect(reconstructRegion(plotted,profile).routes.every(route=>(route.sourceIntervals??[]).every(i=>!i.pathId.startsWith('draft-')&&i.pathId!=='dimension-line'))).toBe(true);
  });
  it('does not select an unproven fragmented family from weight alone or in another view',()=>{
    const noAxes=scene([...heavy.map((_,i)=>line('bold-'+i,p(35,52+i*26),p(100,52+i*26),2.1)),...thin,dimension]);
    expect(selectPipeStrokeFamily(extractPieces(noAxes,profile),profile)).toBeUndefined();
    const lower=scene([...heavy.map(path=>({...path,strokeWidth:.65})),...thin,dimension]);
    expect(selectPipeStrokeFamily(extractPieces(lower,profile),profile)).toBeUndefined();
    const plan={...profile,view:'plan' as const};
    expect(selectPipeStrokeFamily(extractPieces(input,plan),plan)).toBeUndefined();
  });
});
describe('ISO source clip proof and stroke extraction',()=>{
  it('admits broad nested nonzero rectangles without mutating original native clips or paint',()=>{
    const source=line('s',p(35,45),p(250,90),2.159,[rect(0,0,300,300),rect(5,7,295,290)]);
    const before=JSON.stringify(source),s=scene([source]),profile=profileForRegion(s.input.region);
    const pieces=extractPieces(s,profile);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]).toMatchObject({clipped:false,closed:false,interval:{pathId:'s',segmentIndex:0,t0:0,t1:1}});
    expect(reconstructRegion(s,profile).routes).toHaveLength(1);
    expect(JSON.stringify(source)).toBe(before);
  });
  it('rejects edge contact, even-odd, compound, nonrectangular, self-crossing and disjoint clips',()=>{
    const ordinary=rect(0,0,300,300);
    const nonRectangle={rule:'nonzero' as const,subpaths:[polygon([p(0,0),p(300,0),p(280,300),p(0,300)])]};
    const bowtie={rule:'nonzero' as const,subpaths:[polygon([p(0,0),p(300,300),p(300,0),p(0,300)])]};
    for(const clips of [
      [rect(0,0,200,300)], // actual centerline crossing
      [rect(0,44.5,300,300)], // line is inside, stroke ink crosses the boundary
      [rect(0,0,300,300,'evenodd')],
      [{...ordinary,subpaths:[...ordinary.subpaths,...rect(30,30,135,100).subpaths]}],
      [nonRectangle],[bowtie],[ordinary,rect(265,0,300,300)],
    ]){
      const source=line('edge',p(35,45),p(250,90),2.159,clips);
      const s=scene([source]),profile=profileForRegion(s.input.region);
      expect(extractPieces(s,profile)[0].clipped).toBe(true);
      expect(reconstructRegion(s,profile).routes).toEqual([]);
    }
  });
  it('holds hidden paint beyond the control hull, caps, miter and an unsupported hairline extent',()=>{
    const cubic=line('cubic',p(40,50),p(240,50));
    cubic.subpaths[0].operations[1]={type:'curve',p1:p(80,-4),p2:p(180,120),p3:p(240,50)};
    expect(sourceClipMayAffectPath(cubic)).toBe(true);
    const cap={...line('cap',p(3,40),p(70,80),2.5),lineCap:'square' as const};
    expect(sourceClipMayAffectPath(cap)).toBe(true);
    const acute=line('acute',p(30,80),p(20,50),2.159);
    acute.subpaths=[polygon([p(30,80),p(20,50),p(25,80)],false)];
    expect(sourceClipMayAffectPath(acute)).toBe(true);
    expect(sourceClipMayAffectPath({...line('hairline',p(10,40),p(70,40)),strokeWidth:0})).toBe(true);
  });
  it('uses one interval for redundant one-line closure, never reopens actual loop or ambiguous closed elbow',()=>{
    const implicit=line('implicit',p(30,50),p(75,50));
    implicit.subpaths[0].isClosed=true; // source metadata has a closed flag but no separate close segment
    const explicit=line('explicit',p(75,50),p(105,50));
    explicit.subpaths[0]=polygon(explicit.subpaths[0].points);
    const elbow=line('elbow',p(105,50),p(125,75));
    elbow.subpaths=[polygon([p(105,50),p(115,53),p(125,75)],false)];
    elbow.subpaths[0].isClosed=true;
    const loop=line('loop',p(100,180),p(125,180));
    loop.subpaths=[polygon([p(100,180),p(125,180),p(125,210),p(100,210)])];
    const dashed={...explicit,id:'dashed',dashArray:[1,1]};
    const s=scene([implicit,explicit,elbow,loop,dashed]),profile=profileForRegion(s.input.region);
    const pieces=extractPieces(s,profile);
    expect(pieces.filter(q=>!q.closed).map(q=>[q.pathId,q.interval?.segmentIndex])).toEqual([['implicit',0],['explicit',0]]);
    expect(pieces.filter(q=>q.pathId==='loop')).toHaveLength(4);
    expect(pieces.filter(q=>q.pathId==='elbow')).toHaveLength(2);
    expect(pieces.filter(q=>q.pathId==='dashed')).toHaveLength(2);
  });
  it('recovers five dominant plotted strokes from native W n clipping, not 165 thin drafting strokes',async()=>{
    const pdf=await PDFDocument.create(),page=pdf.addPage([300,300]);
    page.pushOperators(rectangle(0,0,300,300),clip(),endPath(),setLineWidth(.308));
    for(let i=0;i<165;i++){
      const x=15+(i%15)*16,y=25+Math.floor(i/15)*4;
      page.pushOperators(moveTo(x,y),lineTo(x+8,y),stroke());
    }
    page.pushOperators(setLineWidth(2.159));
    const chain=[p(35,85),p(100,85),p(125,115),p(155,115),p(175,145),p(245,145)];
    for(let i=1;i<chain.length;i++){
      const a=chain[i-1],b=chain[i];
      page.pushOperators(moveTo(a.x,a.y),lineTo(b.x,b.y),closePath(),stroke());
    }
    page.pushOperators(moveTo(60,225),lineTo(95,225),lineTo(100,255),closePath(),stroke());
    const doc=await getDocument({data:(await pdf.save()).slice(),verbosity:0}).promise;
    try{
      const {input}=scene([]),profile={...profileForRegion(input.region),representation:'mixed' as const};
      const s=await acquireRegion(await doc.getPage(1),input,profile);
      expect(s.notes).toEqual([]);
      expect(s.paths).toHaveLength(171);
      expect(s.paths.every(path=>path.clips?.length===1)).toBe(true);
      expect(s.paths.filter(path=>path.strokeWidth===2.159)).toHaveLength(6);
      expect(s.paths.filter(path=>path.subpaths[0].isClosed)).toHaveLength(6);
      const routes=reconstructRegion(s,profile).routes;
      expect(routes).toHaveLength(5);
      expect(routes.every(route=>route.kind==='thick-stroke'&&route.graphicalWidthPt===2.159&&
        route.sourceIntervals?.length===1&&route.sourceIntervals[0].segmentIndex===0)).toBe(true);
    }finally{await doc.destroy();}
  });
});
