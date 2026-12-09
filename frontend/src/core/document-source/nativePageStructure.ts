import type { PDFPageProxy,PDFDocumentProxy } from 'pdfjs-dist';
import type { OcrPageResult,OcrTableBlock,OcrAnyBlock,OcrWord } from '../ocr/types';
import { readNativePageTextContent } from './nativePageTextContent';
import { readNativeDocumentTables } from './nativeDocumentTables';
import { nativeTableRuns } from './nativeTableRuns';
import { convertTextContentToOcrPageResult } from '../ocr/ocrPdfSourceBridge';
import { extractScaleOneViewportTransform,projectRectWithAffineTransform } from '../ocr/ocrViewportGeometry';
import { invertAffineMatrix } from '../cad-geometry/matrix';
import { sortPageBlocksInReadingOrder } from '../ocr/layout/readingOrderSorter';

/** Full-page projection of common native structure into the existing OCR
 * document contract. A table owns its original raw runs exactly once.
 * Existing prose extraction and reading order are reused, not a parallel
 * layout detector. Table cells are converted back to PDF user space once. */
export async function readNativePageStructure(page:PDFPageProxy,document:Pick<PDFDocumentProxy,'getData'>,signal:AbortSignal):Promise<OcrPageResult|undefined>{
 const viewport=page.getViewport({scale:1}),transform=extractScaleOneViewportTransform(viewport);
 if(!transform||page.view?.length!==4)return;
 const inverse=invertAffineMatrix([...transform]);if(!inverse)return;
 const [x0,y0,x1,y1]=page.view,pageIndex=page.pageNumber-1;
 const rect={x:Math.min(x0,x1),y:Math.min(y0,y1),width:Math.abs(x1-x0),height:Math.abs(y1-y0)};
 const [content,tables]=await Promise.all([
  readNativePageTextContent(page,'raw',()=>page.getTextContent({disableNormalization:true}),signal,'read native page structure text'),
  readNativeDocumentTables(page,rect,signal,document),
 ]);
 signal.throwIfAborted();
 const owned=new Map<string,string>();
 for(const table of tables)for(const id of table.wordIds??[])owned.set(id,table.id);
 const tableWords:OcrWord[]=nativeTableRuns(content.items,pageIndex).filter(w=>owned.has(w.id)).map(w=>({
  id:w.id,pageIndex,text:w.text,normalizedText:w.normalizedText,confidence:w.confidence,bbox:w.bbox,source:'native-pdf',blockId:owned.get(w.id),
 }));
 const items=content.items.flatMap((item,index)=>'str' in item&&!owned.has('native-run-'+pageIndex+'-'+index)?[item]:[]);
 const prose=convertTextContentToOcrPageResult({pageIndex,width:viewport.width,height:viewport.height,viewportTransform:transform,items});
 // Keep physical lines independently addressable for the existing XY-cut
 // sorter. Semantic heading/paragraph classification is a later layout step.
 const lines=(prose.lines??[]).map(line=>({...line,blockId:line.id+':block'}));
 const lineBlocks:OcrAnyBlock[]=lines.map(line=>({
  id:line.blockId,type:'paragraph',pageIndex,rect:line.bbox,bbox:line.bbox,text:line.text,source:'native-pdf',
  confidence:line.confidence,lineIds:[line.id],wordIds:line.wordIds,
 }));
 const tableBlocks:OcrTableBlock[]=tables.map(table=>({
  ...table,rect:projectRectWithAffineTransform(table.rect,inverse),
  bbox:projectRectWithAffineTransform(table.bbox??table.rect,inverse),
  rows:table.rows.map(row=>({...row,cells:row.cells.map(cell=>({...cell,bbox:projectRectWithAffineTransform(cell.bbox,inverse)}))})),
 }));
 const blocks=[...lineBlocks,...tableBlocks];
 const diagnostics=tables.flatMap(table=>(table.readingWarnings??[]).map(message=>({
  level:'warning' as const,code:'TABLE_EXTRACTION_PARTIAL' as const,pageIndex,targetId:table.id,message,
 })));
 return sortPageBlocksInReadingOrder({...prose,status:blocks.length?'success':prose.status,
  words:[...(prose.words??[]).map(w=>({...w,blockId:w.lineId?w.lineId+':block':w.blockId})),...tableWords],
  lines,blocks,diagnostics:[...(prose.diagnostics??[]),...diagnostics]});
}
