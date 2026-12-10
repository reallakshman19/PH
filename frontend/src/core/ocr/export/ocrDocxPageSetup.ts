import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import type { OcrPageResult } from '../types';
import { WRITER_PAGE_PRESETS,type WriterPageSetupV2 } from '../../writer-v2/types';

/** The OCR viewport already records physical display dimensions in points.
 * Keep Writer's existing editable margins; never infer physical dimensions
 * from a raster with no coordinate provenance. */
export function sourceDocxPageSetup(page:OcrPageResult|null):WriterPageSetupV2|undefined{
 if(!page||page.geometryProvenance!=='pdf-user-space-v2')return;
 const {width,height}=page,base=WRITER_PAGE_PRESETS.Letter;
 if(typeof width!=='number'||typeof height!=='number'||!Number.isFinite(width)||!Number.isFinite(height)||width<=base.marginLeft+base.marginRight||height<=base.marginTop+base.marginBottom)return;
 const boxes=page.viewportTransform?page.blocks.filter(b=>b.source==='native-pdf'||b.type==='table').map(b=>projectRectWithAffineTransform(b.rect,page.viewportTransform!)).filter(b=>b.width>0&&b.height>0&&b.x>=0&&b.y>=0&&b.x+b.width<=width+.1&&b.y+b.height<=height+.1):[];
 // Preserve only witnessed content edges and never increase standard margins
 // based on a sparse or intentionally blank page.
 const left=boxes.length?Math.min(base.marginLeft,...boxes.map(b=>b.x)):base.marginLeft;
 const right=boxes.length?Math.min(base.marginRight,...boxes.map(b=>Math.max(0,width-b.x-b.width))):base.marginRight;
 const top=boxes.length?Math.min(base.marginTop,...boxes.map(b=>b.y)):base.marginTop;
 const bottom=boxes.length?Math.min(base.marginBottom,...boxes.map(b=>Math.max(0,height-b.y-b.height))):base.marginBottom;
 return {...base,preset:'Custom',width,height,marginLeft:left,marginRight:right,marginTop:top,marginBottom:bottom};
}
