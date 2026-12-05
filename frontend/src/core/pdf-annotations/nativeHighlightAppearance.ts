import { colorCommand, readNumbers } from './nativeAnnotationAppearanceStyle';
type Lib=typeof import('pdf-lib');
type PDFDocument=import('pdf-lib').PDFDocument;
type PDFDict=import('pdf-lib').PDFDict;

/** A viewer-drawn highlight has no directional baseline: its visible region
 * is the convex quadrilateral. Normalize either conventional Z-order or
 * perimeter order without relying on text reading direction. */
export function buildNativeHighlightAppearance(doc:PDFDocument,annotation:PDFDict,rect:readonly number[],lib:Lib) {
  if(annotation.has(lib.PDFName.of('OC')))throw Error('optional content /OC');
  const source=annotation.lookupMaybe(lib.PDFName.of('QuadPoints'),lib.PDFArray);
  if(!source||source.size()<8||source.size()%8)throw Error('invalid /QuadPoints');
  const values=readNumbers(source,'QuadPoints',lib);
  const paint=annotation.has(lib.PDFName.of('C'))?colorCommand(annotation,'C',lib)?.replace(/(?:RG|G|K)$/,op=>op.toLowerCase()):'1 1 0 rg';
  if(!paint)return null;
  const alpha=annotation.lookupMaybe(lib.PDFName.of('CA'),lib.PDFNumber)?.asNumber()??1;
  if(!Number.isFinite(alpha)||alpha<0||alpha>1)throw Error('invalid /CA');
  if(alpha===0)return null;
  const bounds=[Math.min(rect[0],rect[2]),Math.min(rect[1],rect[3]),Math.max(rect[0],rect[2]),Math.max(rect[1],rect[3])];
  const commands=['q','/HighlightBlend gs',paint];
  const f=lib.numberToString;
  for(let i=0;i<values.length;i+=8){
    const points=Array.from({length:4},(_,j)=>({x:values[i+j*2],y:values[i+j*2+1]}));
    const cx=points.reduce((s,v)=>s+v.x,0)/4,cy=points.reduce((s,v)=>s+v.y,0)/4;
    points.sort((a,b)=>Math.atan2(a.y-cy,a.x-cx)-Math.atan2(b.y-cy,b.x-cx));
    const turns=points.map((p,j)=>{const q=points[(j+1)%4],r=points[(j+2)%4];return (q.x-p.x)*(r.y-q.y)-(q.y-p.y)*(r.x-q.x);});
    if(!turns.every(t=>t>1e-9)&&!turns.every(t=>t< -1e-9))throw Error('non-convex or degenerate /QuadPoints');
    for(const point of points){bounds[0]=Math.min(bounds[0],point.x);bounds[1]=Math.min(bounds[1],point.y);bounds[2]=Math.max(bounds[2],point.x);bounds[3]=Math.max(bounds[3],point.y);}
    points.forEach((p,j)=>commands.push([p.x,p.y].map(f).join(' ')+(j?' l':' m')));
    commands.push('h f');
  }
  commands.push('Q');
  // /CA is applied once by the existing flatten placement path. Multiply
  // preserves visible black text underneath viewer-generated highlighting.
  const gs=doc.context.register(doc.context.obj({Type:'ExtGState',BM:'Multiply'}));
  return {bounds,stream:doc.context.flateStream(commands.join('\n')+'\n',{Type:'XObject',Subtype:'Form',FormType:1,BBox:bounds,Resources:{ExtGState:{HighlightBlend:gs}}})};
}
