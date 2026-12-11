import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import type { OcrPageResult,OcrWord,PdfRect } from '../types';
import {resolveOcrSourcePageIndex} from '../ocrPageSourceIndex';
import { WRITER_PAGE_PRESETS,type WriterPageSetupV2 } from '../../writer-v2/types';

/** The OCR viewport already records physical display dimensions in points.
 * Keep Writer's existing editable margins; never infer physical dimensions
 * from a raster with no coordinate provenance. */
export function sourceDocxPageSetup(page:OcrPageResult|null):WriterPageSetupV2|undefined{
 if(!page||page.geometryProvenance!=='pdf-user-space-v2')return;
 const {width,height}=page,base=WRITER_PAGE_PRESETS.Letter;
 if(typeof width!=='number'||typeof height!=='number'||!Number.isFinite(width)||!Number.isFinite(height)||width<=base.marginLeft+base.marginRight||height<=base.marginTop+base.marginBottom)return;
 const byId=new Map<string,OcrWord[]>();for(const word of page.words??[]){const items=byId.get(word.id)??[];items.push(word);byId.set(word.id,items);}
 const pageIndex=resolveOcrSourcePageIndex(page,0);
 const claims=new Map<string,number>();for(const block of page.blocks){const ids=new Set([...(block.wordIds??[]),...(block.type==='table'?(block.rows??[]).flatMap(row=>row.cells.flatMap(cell=>cell.wordIds??[])):[])]);for(const id of ids)claims.set(id,(claims.get(id)??0)+1);}
 const contains=(outer:PdfRect,inner:PdfRect)=>[inner.x,inner.y,inner.width,inner.height].every(Number.isFinite)&&inner.width>0&&inner.height>0&&inner.x>=outer.x-.1&&inner.y>=outer.y-.1&&inner.x+inner.width<=outer.x+outer.width+.1&&inner.y+inner.height<=outer.y+outer.height+.1;
 const owned=(b:OcrPageResult['blocks'][number])=>!!b.wordIds?.length&&new Set(b.wordIds).size===b.wordIds.length&&b.wordIds.every(id=>{const words=byId.get(id);return claims.get(id)===1&&words?.length===1&&words[0].pageIndex===pageIndex&&(!page.pageId||words[0].pageId===page.pageId)&&contains(b.rect,words[0].bbox);});
 const verifiedImage=(b:OcrPageResult['blocks'][number])=>b.type==='figure'&&b.source==='native-image-placement'&&
  (page.sourceImageRegions??[]).some(r=>r.x===b.rect.x&&r.y===b.rect.y&&r.width===b.rect.width&&r.height===b.rect.height);
 const boxes=page.viewportTransform?page.blocks.filter(b=>b.source==='native-pdf'||b.type==='table'||owned(b)||verifiedImage(b)).map(b=>projectRectWithAffineTransform(b.rect,page.viewportTransform!)).filter(b=>b.width>0&&b.height>0&&b.x>=0&&b.y>=0&&b.x+b.width<=width+.1&&b.y+b.height<=height+.1):[];
 // Preserve only witnessed content edges and never increase standard margins
 // based on a sparse or intentionally blank page.
 const left=boxes.length?Math.min(base.marginLeft,...boxes.map(b=>b.x)):base.marginLeft;
 const right=boxes.length?Math.min(base.marginRight,...boxes.map(b=>Math.max(0,width-b.x-b.width))):base.marginRight;
 const top=boxes.length?Math.min(base.marginTop,...boxes.map(b=>b.y)):base.marginTop;
 const bottom=boxes.length?Math.min(base.marginBottom,...boxes.map(b=>Math.max(0,height-b.y-b.height))):base.marginBottom;
 return {...base,preset:'Custom',width,height,marginLeft:left,marginRight:right,marginTop:top,marginBottom:bottom};
}
