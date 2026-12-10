import type { OcrPageResult } from '../types';
import { WRITER_PAGE_PRESETS,type WriterPageSetupV2 } from '../../writer-v2/types';

/** The OCR viewport already records physical display dimensions in points.
 * Keep Writer's existing editable margins; never infer physical dimensions
 * from a raster with no coordinate provenance. */
export function sourceDocxPageSetup(page:OcrPageResult|null):WriterPageSetupV2|undefined{
 if(!page||page.geometryProvenance!=='pdf-user-space-v2')return;
 const {width,height}=page,base=WRITER_PAGE_PRESETS.Letter;
 if(typeof width!=='number'||typeof height!=='number'||!Number.isFinite(width)||!Number.isFinite(height)||width<=base.marginLeft+base.marginRight||height<=base.marginTop+base.marginBottom)return;
 return {...base,preset:'Custom',width,height};
}
