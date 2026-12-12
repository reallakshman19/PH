export interface InkBox {x:number;y:number;width:number;height:number}
export interface InkLine {id:string;text:string;box:InkBox;owner?:string}
export interface CaptionAnchor {id:string;box:InkBox;lineIds:readonly string[]}
export const explicitFigureCaption=(text:string)=>/^\s*(?:fig(?:ure)?\.?\s*\d+[a-z]?[.:,–—-])\s+\S/iu.test(text);
const valid=(b:InkBox)=>[b.x,b.y,b.width,b.height].every(Number.isFinite)&&b.width>0&&b.height>0;
const overlap=(a:InkBox,b:InkBox)=>Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x));
/** Caption-anchored, observed non-text ink. This identifies a crop, not a
 * reconstructed vector drawing. No text is removed or replaced. */
export function findRasterFigureEvidence(input:{gray:Uint8Array;width:number;height:number;lines:readonly InkLine[];captions:readonly CaptionAnchor[];excluded:readonly InkBox[]}){
 const {gray,width,height}=input;
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<2||height<2||gray.length!==width*height)return [];
 const result:{captionId:string;box:InkBox}[]=[];
 for(const c of input.captions){
  if(!valid(c.box)||!c.lineIds.length||new Set(c.lineIds).size!==c.lineIds.length)continue;
  const owned=c.lineIds.map(id=>input.lines.filter(l=>l.id===id));
  if(owned.some(ls=>ls.length!==1||!valid(ls[0].box))||!explicitFigureCaption(owned[0][0].text))continue;
  const b=c.box,h=owned[0][0].box.height;
  // A paragraph/heading boundary, not a single diagram label, bounds the search.
  const preceding=input.lines.filter(l=>!c.lineIds.includes(l.id)&&valid(l.box)&&l.box.y+l.box.height<=b.y&&overlap(l.box,b)>=Math.min(l.box.width,b.width)*.8&&l.box.width>=b.width*.55&&l.text.trim().split(/\s+/u).length>=4);
  if(!preceding.length)continue;
  const last=preceding.reduce((a,l)=>l.box.y+l.box.height>a.box.y+a.box.height?l:a);
  let top=last.box.y+last.box.height;
  // Keep short terminal lines of the same preceding paragraph outside the crop.
  for(const l of [...input.lines].sort((a,b)=>a.box.y-b.box.y))if(((last.owner&&l.owner===last.owner)||(/^\s*\p{Ll}/u.test(l.text)&&/[.!?]\s*$/u.test(l.text)&&Math.abs(l.box.x-last.box.x)<=h))&&l.text.trim()&&l.box.y>=top-h*.25&&l.box.y<=top+h*1.5&&l.box.y+l.box.height<=b.y&&overlap(l.box,b)>0)top=Math.max(top,l.box.y+l.box.height);
  const x0=Math.max(0,Math.floor(b.x-h)),x1=Math.min(width,Math.ceil(b.x+b.width+h));
  const y0=Math.max(0,Math.ceil(top+h*.15)),y1=Math.min(height,Math.floor(b.y));
  if(x1-x0<4*h||y1-y0<3*h||y1-y0>b.width*1.5)continue;
  const box={x:x0,y:y0,width:x1-x0,height:y1-y0};
  if(input.excluded.some(r=>valid(r)&&overlap(r,box)>0&&r.y<y1&&r.y+r.height>y0))continue;
  // Erase only positioned *text* in the diagnostic mask. Long graphic strokes
  // or a connected non-text body must still be present in the actual pixels.
  const w=box.width,hh=box.height,mask=new Uint8Array(w*hh);
  for(let y=0;y<hh;y++)for(let x=0;x<w;x++)if(gray[(y+y0)*width+x+x0]<150)mask[y*w+x]=1;
  for(const l of input.lines){if(!l.text.trim()||!valid(l.box)||overlap(l.box,box)<=0)continue;
   const lx=Math.max(0,Math.floor(l.box.x-x0)),rx=Math.min(w,Math.ceil(l.box.x+l.box.width-x0));
   const ly=Math.max(0,Math.floor(l.box.y-y0)),ry=Math.min(hh,Math.ceil(l.box.y+l.box.height-y0));
   if(rx<=lx||ry<=ly)continue;for(let y=ly;y<ry;y++)mask.fill(0,y*w+lx,y*w+rx);
  }
  let witnessed=false;
  const queue=new Int32Array(mask.length);
  for(let i=0;i<mask.length&&!witnessed;i++)if(mask[i]){
   let read=0,write=1,minX=w,maxX=0,minY=hh,maxY=0;queue[0]=i;mask[i]=0;
   while(read<write){const p=queue[read++],x=p%w,y=Math.floor(p/w);minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){if(!dx&&!dy)continue;const nx=x+dx,ny=y+dy;if(nx<0||nx>=w||ny<0||ny>=hh)continue;const n=ny*w+nx;if(mask[n]){mask[n]=0;queue[write++]=n;}}
   }
   const dx=maxX-minX+1,dy=maxY-minY+1;
   // A line alone can be a separator or formula bar. Require a genuinely
   // two-dimensional connected component with graphic-scale extent.
   witnessed=dx>=3*h&&dy>=2*h&&write>=h*h;
  }
  if(witnessed)result.push({captionId:c.id,box});
 }
 // Competing candidates remain unassigned instead of duplicating one crop.
 return result.filter((a,i)=>!result.some((b,j)=>i!==j&&overlap(a.box,b.box)>0&&a.box.y<b.box.y+b.box.height&&b.box.y<a.box.y+a.box.height));
}
