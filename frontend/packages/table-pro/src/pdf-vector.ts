import {displayedToPdf,layoutInPoints,type Point,type PointTableLayout,type TableDraw,type PageBasis,type PointRect,type PointFontMetrics} from './overlay-sdk.js';
import type {TextRun} from './content.js';
import type {Table} from './core.js';
import type {RegionFragment} from './region-flow.js';
export interface PdfFontPort {width(text:string,sizePt:number):number;ascent(sizePt:number):number}
export interface PdfFontRegistry<F extends PdfFontPort> {resolve(run:TextRun):F}
export interface PdfVectorSink<F extends PdfFontPort> {
 fill(points:readonly Point[],color:string):void;
 line(from:Point,to:Point,width:number,color:string,dash?:number[]):void;
 text(text:string,baseline:Point,size:number,angle:number,font:F,color:string):void;
}
const effective=(r:TextRun)=>(r.size??10.5)*(r.script&&r.script!=='normal'?.72:1);
/** Supply the same font registry to layout and vector output. No second wrap pass. */
export function pdfFontMetrics<F extends PdfFontPort>(fonts:PdfFontRegistry<F>):PointFontMetrics{return {widthPt:(s,r)=>fonts.resolve(r).width(s,effective(r))};}
export function preparePdfTable<F extends PdfFontPort>(table:Table,widthPt:number,fonts:PdfFontRegistry<F>):PointTableLayout{return layoutInPoints(table,{widthPt,mode:'page',metrics:pdfFontMetrics(fonts)});}
export interface PdfPlacement {rect:PointRect;basis:PageBasis;scale?:number}
/** Convert physical display points into raw PDF user units exactly once. */
export function renderPdfTable<F extends PdfFontPort>(draw:readonly TableDraw[],placement:PdfPlacement,fonts:PdfFontRegistry<F>,sink:PdfVectorSink<F>):void{
 const {rect,basis}=placement,scale=placement.scale??1,unit=scale/basis.userUnit;
 const point=(p:Point)=>displayedToPdf({x:rect.x+p.x*scale,y:rect.y+rect.height-p.y*scale},basis);
 const stroke=(a:Point,b:Point,w:number,color:string,dash?:number[])=>sink.line(point(a),point(b),w*unit,color,dash?.map(n=>n*unit));
 for(const d of draw){if(d.kind==='fill'){const r=d.rect;sink.fill([{x:r.x,y:r.y},{x:r.x+r.width,y:r.y},{x:r.x+r.width,y:r.y+r.height},{x:r.x,y:r.y+r.height}].map(point),d.color);}
 else if(d.kind==='line'){if(d.style==='none'||d.widthPt<=0)continue;if(d.style==='double'){const dx=d.to.x-d.from.x,dy=d.to.y-d.from.y,len=Math.hypot(dx,dy);if(!len)continue;for(const sign of [-1,1]){const v={x:-dy/len*d.widthPt/3*sign,y:dx/len*d.widthPt/3*sign};stroke({x:d.from.x+v.x,y:d.from.y+v.y},{x:d.to.x+v.x,y:d.to.y+v.y},d.widthPt/3,d.color);}}
 else stroke(d.from,d.to,d.widthPt,d.color,d.style==='dashed'?[3*d.widthPt,2*d.widthPt]:d.style==='dotted'?[d.widthPt,2*d.widthPt]:undefined);}
 else {if(!d.run.text)continue;const font=fonts.resolve(d.run),a=font.ascent(d.sizePt),base={x:d.at.x,y:d.at.y+a};sink.text(d.run.text,point(base),d.sizePt*unit,basis.rotation,font,d.run.color??'#000000');
 const color=d.run.color??'#000000',w=Math.max(.35,d.sizePt*.055);if(d.run.underline)stroke({x:base.x,y:base.y+d.sizePt*.13},{x:base.x+d.widthPt,y:base.y+d.sizePt*.13},w,color);if(d.run.strikethrough)stroke({x:base.x,y:base.y-d.sizePt*.3},{x:base.x+d.widthPt,y:base.y-d.sizePt*.3},w,color);}
 }
}
export function renderPdfFragment<F extends PdfFontPort>(fragment:RegionFragment,fonts:PdfFontRegistry<F>,sink:PdfVectorSink<F>):void{renderPdfTable(fragment.draw,{...fragment.region,scale:fragment.scale},fonts,sink);}
/** Structural adapter for pdf-lib, supplied by the host. The core bundles no PDF library. */
export interface PdfLibFont {widthOfTextAtSize(text:string,size:number):number;heightAtSize(size:number,options?:{descender?:boolean}):number}
export interface PdfLibPage<F,C,R> {drawRectangle(options:{x:number;y:number;width:number;height:number;color:C}):void;drawLine(options:{start:Point;end:Point;thickness:number;color:C;dashArray?:number[]}):void;drawText(text:string,options:{x:number;y:number;size:number;font:F;color:C;rotate:R}):void}
export interface PdfLibNamespace<C,R> {rgb(r:number,g:number,b:number):C;degrees(n:number):R}
export type WrappedPdfLibFont<F extends PdfLibFont> = PdfFontPort&{native:F};
export function wrapPdfLibFont<F extends PdfLibFont>(native:F):WrappedPdfLibFont<F>{return {native,width:(s,size)=>native.widthOfTextAtSize(s,size),ascent:size=>native.heightAtSize(size,{descender:false})};}
export function pdfLibSink<F extends PdfLibFont,C,R>(page:PdfLibPage<F,C,R>,lib:PdfLibNamespace<C,R>):PdfVectorSink<WrappedPdfLibFont<F>>{const color=(s:string)=>{let h=s.trim().replace(/^#/,'');if(/^[0-9a-f]{3}$/i.test(h))h=h.split('').map(c=>c+c).join('');if(!/^[0-9a-f]{6}$/i.test(h))h='000000';return lib.rgb(...[0,2,4].map(i=>parseInt(h.slice(i,i+2),16)/255) as [number,number,number]);};return {fill:(ps,c)=>{const xs=ps.map(p=>p.x),ys=ps.map(p=>p.y);page.drawRectangle({x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys),color:color(c)});},line:(a,b,w,c,dash)=>page.drawLine({start:a,end:b,thickness:w,color:color(c),...(dash?{dashArray:dash}:{})}),text:(s,p,size,angle,font,c)=>page.drawText(s,{x:p.x,y:p.y,size,font:font.native,color:color(c),rotate:lib.degrees(angle)})};}
