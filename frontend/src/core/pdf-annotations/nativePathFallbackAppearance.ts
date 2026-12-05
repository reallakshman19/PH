import {colorCommand,readNumbers,readStroke} from './nativeAnnotationAppearanceStyle';
type Lib=typeof import('pdf-lib');
type PDFDocument=import('pdf-lib').PDFDocument;
type PDFDict=import('pdf-lib').PDFDict;
/** Reconstruct only the native paths that actually exist in /Vertices or
 * /InkList. No editor overlay, invented spline or raster approximation. */
export function buildNativePathFallbackAppearance(doc:PDFDocument,annotation:PDFDict,rect:readonly number[],lib:Lib,kind:'Polygon'|'Ink'){
  const key=lib.PDFName.of;
  if(annotation.has(key('OC'))||annotation.has(key('Measure')))throw Error('unsupported optional content or measurement');
  const effect=annotation.lookupMaybe(key('BE'),lib.PDFDict);
  if(effect&&effect.lookupMaybe(key('S'),lib.PDFName)?.decodeText()!=='S')throw Error('unsupported border effect');
  const {width,dash}=readStroke(annotation,lib);
  const stroke=width>0?colorCommand(annotation,'C',lib):null;
  const fill=kind==='Polygon'?colorCommand(annotation,'IC',lib):null;
  if(!stroke&&!fill)return null;
  let paths:number[][];
  if(kind==='Polygon'){
    const vertices=annotation.lookupMaybe(key('Vertices'),lib.PDFArray);
    if(!vertices)throw Error('missing /Vertices');
    paths=[readNumbers(vertices,'Vertices',lib)];
  }else{
    const list=annotation.lookupMaybe(key('InkList'),lib.PDFArray);
    if(!list||!list.size())throw Error('missing /InkList');
    paths=Array.from({length:list.size()},(_,i)=>readNumbers(list.lookup(i,lib.PDFArray),'InkList',lib));
  }
  if(paths.some(p=>p.length%2||p.length<(kind==='Polygon'?6:4)))throw Error('invalid native path geometry');
  const bounds=[Math.min(rect[0],rect[2]),Math.min(rect[1],rect[3]),Math.max(rect[0],rect[2]),Math.max(rect[1],rect[3])];
  const f=lib.numberToString,commands=['q'];
  if(stroke)commands.push(stroke,f(width)+' w','1 J','1 j','['+dash.map(f).join(' ')+'] 0 d');
  if(fill)commands.push(fill);
  for(const path of paths){
    for(let i=0;i<path.length;i+=2){
      const x=path[i],y=path[i+1],m=stroke?width/2:0;
      bounds[0]=Math.min(bounds[0],x-m);bounds[1]=Math.min(bounds[1],y-m);
      bounds[2]=Math.max(bounds[2],x+m);bounds[3]=Math.max(bounds[3],y+m);
      commands.push(f(x)+' '+f(y)+(i?' l':' m'));
    }
    if(kind==='Polygon')commands.push('h');
    commands.push(stroke?(fill?'B':'S'):'f');
  }
  commands.push('Q');
  return {bounds,stream:doc.context.flateStream(commands.join('\n')+'\n',{Type:'XObject',Subtype:'Form',FormType:1,BBox:bounds,Resources:{}})};
}
