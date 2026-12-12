import {WRITER_PAGE_PRESETS,type PdfRect,type WriterPageSetupV2} from '../../types';
import type {PortableExportBlock,PortableImageBlock} from './types';
const right=(r:PdfRect)=>r.x+r.width,bottom=(r:PdfRect)=>r.y+r.height;
const valid=(r:PdfRect|undefined):r is PdfRect=>!!r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
export interface SourceFlowImagePair {left:PortableImageBlock;right:PortableImageBlock;tabPt:number;bodyWidth:number}
/** The existing flow layout is preserved for authored, captioned, intersecting
 * or vertically separated images. Only two consecutive verified source image
 * placements with overlapping vertical bands and disjoint x extents share a
 * row. Keep both independent image assets and natural aspect ratios. */
export function sourceFlowImagePair(first:PortableExportBlock,second:PortableExportBlock|undefined,rects:ReadonlyMap<string,PdfRect>|undefined,pageSetup?:WriterPageSetupV2):SourceFlowImagePair|undefined{
 if(first.type!=='image'||second?.type!=='image'||first.pageIndex===undefined||first.pageIndex!==second.pageIndex||!first.elementId||!second.elementId||first.elementId===second.elementId||first.caption||second.caption||first.keepWithSourceCaption||second.keepWithSourceCaption||first.sourceAnchor||second.sourceAnchor)return;
 const a=rects?.get(first.elementId),b=rects?.get(second.elementId);
 if(!valid(a)||!valid(b)||Math.min(bottom(a),bottom(b))<=Math.max(a.y,b.y))return;
 const [left,rightBlock,l,r]=a.x<=b.x?[first,second,a,b]:[second,first,b,a];
 if(right(l)>=r.x)return;
 // Match the existing default Word sheet (A4); an explicitly selected Writer
 // page setup overrides it. Never rescale an image solely to force a pair.
 const setup=pageSetup??WRITER_PAGE_PRESETS.A4,bodyWidth=setup.width-setup.marginLeft-setup.marginRight;
 const tabPt=r.x-l.x;
 if(!Number.isFinite(bodyWidth)||bodyWidth<=0||right(r)-l.x>bodyWidth)return;
 if(typeof left.width!=='number'||typeof rightBlock.width!=='number'||left.width<=0||rightBlock.width<=0||left.width>tabPt||tabPt+rightBlock.width>bodyWidth)return;
 return {left,right:rightBlock,tabPt,bodyWidth};
}
