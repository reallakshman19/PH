import type {OcrPageResult,PdfRect} from '../types';

const right=(r:PdfRect)=>r.x+r.width;
const bottom=(r:PdfRect)=>r.y+r.height;
const center=(r:PdfRect)=>r.x+r.width/2;
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
const contains=(a:PdfRect,b:PdfRect)=>b.x>=a.x-.1&&b.y>=a.y-.1&&right(b)<=right(a)+.1&&bottom(b)<=bottom(a)+.1;
const overlaps=(a:PdfRect,b:PdfRect)=>a.x<right(b)&&right(a)>b.x&&a.y<bottom(b)&&bottom(a)>b.y;
type Projection=(rect:PdfRect)=>PdfRect;

/** Export-only background/figure ownership for a narrowly witnessed mixed
 * page: one page-sized raster, contained image paints, an explicit caption
 * above them and a distinct broad editable text boundary below. Keep the
 * complete horizontal source band; do not guess the outline of a drawing.
 * Ambiguous/multiple figures or crossing blocks retain the old projection. */
export function planCaptionedMixedPage(page:OcrPageResult,project:Projection,restore:Projection){
 const w=page.width,h=page.height;
 if(page.pageType!=='mixed'||page.geometryProvenance!=='pdf-user-space-v2'||!w||!h||!Number.isFinite(w)||!Number.isFinite(h))return;
 const regions=page.sourceImageRegions??[];
 if(regions.length<2||regions.some(r=>!valid(r)))return;
 const mapped=regions.map(project),sheet={x:0,y:0,width:w,height:h};
 const full=mapped.flatMap((r,i)=>contains(r,sheet)&&contains(sheet,r)?[i]:[]);
 if(full.length!==1)return;
 const fragments=mapped.filter((_,i)=>i!==full[0]);
 if(fragments.some(r=>!contains(sheet,r)))return;
 const items=page.blocks.map(b=>({b,r:project(b.rect)}));
 if(items.some(i=>!valid(i.r)||i.b.source!=='native-pdf'||i.b.type==='table'||i.b.type==='equation'||!i.b.wordIds?.length))return;
 const anchors=items.filter(i=>i.b.type==='caption'&&/^\s*fig(?:ure)?\.?\s+\d/iu.test(i.b.text??''));
 if(anchors.length!==1)return;
 const a=anchors[0],size=a.r.height;
 const ordered=items.slice().sort((a,b)=>a.r.y-b.r.y||a.r.x-b.r.x);
 let top=bottom(a.r);
 // A centered adjacent title belongs to the caption rather than the crop.
 const subtitle=ordered.filter(i=>i!==a&&i.r.y>=top-.1&&i.r.y-top<=size&&Math.abs(center(i.r)-center(a.r))<=size&&i.r.height<=size*1.25);
 if(subtitle.length>1)return;
 if(subtitle.length===1)top=bottom(subtitle[0].r);
 const fragmentBottom=Math.max(...fragments.map(bottom));
 const end=ordered.find(i=>i.r.y>=fragmentBottom&&i.r.y>top+4*size&&i.r.width>=w/2&&i.b.type==='paragraph'&&(i.b.text??'').trim().split(/\s+/u).length>=6);
 if(!end)return;
 const band={x:0,y:top,width:w,height:end.r.y-top};
 if(!contains(sheet,band)||fragments.some(r=>!contains(band,r)))return;
 const inside=items.filter(i=>overlaps(i.r,band));
 if(inside.length<2||inside.some(i=>!contains(band,i.r)||i.b.type==='caption'))return;
 const tail=items.filter(i=>i.r.y>=bottom(band)&&i.b.type==='paragraph'&&i.r.width>=w/4);
 if(tail.length<3)return;
 const ids=new Set(inside.map(i=>i.b.id));
 if(ids.size!==inside.length)return;
 return {rect:restore(band),backgroundRect:regions[full[0]],ownedBlockIds:ids};
}
