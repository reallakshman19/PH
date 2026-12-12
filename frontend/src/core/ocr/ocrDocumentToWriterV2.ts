import {createRasterNumericFractionProjector} from './layout/rasterNumericFractionProjection';
import {createRasterMathProjector} from './layout/rasterMathProjection';
import {createNativeMathProjector,type SourceMathProjection} from '../document-source/nativeMathProjection';
import { throwIfAborted } from '../cancellation/operationCancellation';
import { findContinuedTablePairs } from './ocrContinuedTableHeaders';
import { reflowSourceParagraph,sourceTextEditorState } from './nativeOcrTextRuns';
import { indexOcrSourcePages } from './ocrPageSourceIndex';
import { recoverOcrTableForInsertion } from './ocrTableFallback';
import { importOcrTable } from './ocrTableImport';
import { assertOcrOutput } from './ocrOutputPolicy';
import type {
  WriterElementV2,
} from '../writer-v2/types';
import type { OcrDocumentResult, OcrTableBlock } from './types';
import { sortPageBlocksInReadingOrder } from './layout/readingOrderSorter';
import type {SourceLeaderEntry} from './export/sourceLeaderProjection';

export interface OcrWriterConversionOptions {
  /**
   * Document fingerprint to associate with created Writer elements.
   * Defaults to result.documentFingerprint.
   */
  documentFingerprint?: string;
  /**
   * Advisory confidence threshold (0 to 1). Available readings remain editable.
   */
  minConfidence?: number;
  /**
   * Whether to include detected tables as 'tableBox' Writer elements.
   * Defaults to true.
   */
  includeTables?: boolean;
  /**
   * Whether to include text paragraphs and headings as 'richTextBox' Writer elements.
   * Defaults to true.
   */
  includeText?: boolean;
  /**
   * Optional custom timestamp ISO string.
   */
  now?: string;
  /** Original evidence may contain conflicts withheld from positioned projection. */
  continuationEvidence?:OcrDocumentResult;
  /** Auto-flow Word only: remove corroborated physical paragraph wraps. */
  reflowSourceParagraphs?:boolean;
  /** Export-only namespace: deterministic IDs for the same physical source. */
  sourceProjectionNamespace?:string;
  /** Export-only measured semantic projection; never changes stored OCR. */
  sourceLeaderEntries?:ReadonlyMap<number,ReadonlyMap<string,SourceLeaderEntry>>;
  /** Measured spatial math groups are export-only, keyed by current physical page and block. */
  sourceMathGroups?:ReadonlyMap<number,ReadonlyMap<string,SourceMathProjection>>;
}

export interface OcrDocumentToWriterConversionResult {
  elements: WriterElementV2[];
  pageCount: number;
  convertedBlockCount: number;
  tableCount: number;
  textCount: number;
  warnings?: string[];
  /** Export-only verified linear equation text, keyed by created element. */
  sourceEquations?: ReadonlyMap<string,string>;
  /** Export-only native source math spans, with exact text evidence. */
  sourceMathProjections?:ReadonlyMap<string,SourceMathProjection>;
  sourceRepeatHeaders?: ReadonlySet<string>;
  sourceTableContinuations?: readonly {previous:string;next:string;caption:string}[];
  /** Conflicting readings retained as source records, not positioned overlays. */
  sourceAlternatives?: ReadonlyMap<number,import('./types').OcrPageResult[]>;
}

/**
 * Converts a complete multi-page OCR document result into native Writer V2 elements.
 * 
 * Accurately translates:
 * - Table blocks -> 'tableBox' elements with structured columns, rows, and cells.
 * - Text and headings -> 'richTextBox' elements with preserved spatial positioning.
 * - Applies reading-order sorting per page to preserve natural layout sequence.
 */
export function convertOcrDocumentToWriterElements(
  result: OcrDocumentResult,
  options: OcrWriterConversionOptions = {},
): OcrDocumentToWriterConversionResult {
  const steps=projectOcrDocument(result,options);
  let step=steps.next();while(!step.done)step=steps.next();return step.value;
}
export async function convertOcrDocumentToWriterElementsAsync(result:OcrDocumentResult,options:OcrWriterConversionOptions={},signal?:AbortSignal){
  throwIfAborted(signal,'prepare OCR reconstruction');
  const steps=projectOcrDocument(result,options);
  let step=steps.next();
  while(!step.done){
    if(signal)await new Promise<void>(resolve=>setTimeout(resolve,0));
    throwIfAborted(signal,'reconstruct OCR pages');
    step=steps.next();
  }
  return step.value;
}
function* projectOcrDocument(result:OcrDocumentResult,options:OcrWriterConversionOptions):Generator<void,OcrDocumentToWriterConversionResult,void>{
  assertOcrOutput(result);
  if (!result || !result.pages || result.pages.length === 0) {
    return {
      elements: [],
      pageCount: 0,
      convertedBlockCount: 0,
      tableCount: 0,
      textCount: 0,
    };
  }

  const fingerprint = options.documentFingerprint || result.documentFingerprint || 'doc-default';
  const minConfidence = options.minConfidence ?? 0.0;
  const includeTables = options.includeTables ?? true;
  const includeText = options.includeText ?? true;
  const timestamp = options.now ?? new Date().toISOString();
  const insertionNamespace=options.sourceProjectionNamespace??crypto.randomUUID();

  const elements: WriterElementV2[] = [];
  let tableCount = 0;
  let textCount = 0;
  const warnings:string[]=[];
  let lowConfidenceCount=0;

  const sourceEquations=new Map<string,string>();
  const sourceMathProjections=new Map<string,SourceMathProjection>();
  const sourceRepeatHeaders=new Set<string>();
  const continuations=includeTables?findContinuedTablePairs(options.continuationEvidence??result):[];
  const elementIds=new Map<string,string|null>();
  const key=(page:number,id:string)=>JSON.stringify([page,id]);
  const {byIndex,duplicates,alternatives}=indexOcrSourcePages(result.pages);
  if(duplicates.length)warnings.push('Duplicate physical OCR page records detected: '+[...new Set(duplicates)].map(i=>i+1).join(', ')+'. Equivalent records coalesced; conflicting records require source review.');
  let firstPage=true;
  for(const [pageIndex,rawPage] of byIndex){
    if(!firstPage)yield;
    firstPage=false;
    const page = sortPageBlocksInReadingOrder(rawPage);
    const blocks = page.blocks ?? [];
    const mathProjector=options.sourceProjectionNamespace?createNativeMathProjector(page):undefined;
    const rasterMath=options.sourceProjectionNamespace?createRasterMathProjector(page):undefined;
    const numericFractions=options.sourceProjectionNamespace?createRasterNumericFractionProjector(page):undefined;

    blocks.forEach((sourceBlock, bIdx) => {
      const leader=options.sourceLeaderEntries?.get(pageIndex)?.get(sourceBlock.id);
      const block=leader?.block??(options.reflowSourceParagraphs&&sourceBlock.type==='paragraph'?reflowSourceParagraph(sourceBlock):sourceBlock);
      const confidence = block.confidence ?? 1.0;
      if (block.type !== 'table' && confidence < minConfidence) lowConfidenceCount++;

      const rect = block.rect ?? block.bbox ?? { x: 50, y: 50, width: 200, height: 30 };
      const baseId = `ocr-elem-p${pageIndex}-b${bIdx}-${insertionNamespace}`;
      const sourceKey=key(pageIndex,block.id);
      elementIds.set(sourceKey,elementIds.has(sourceKey)?null:baseId);

      if (block.type === 'table') {
        if (!includeTables) return;

        const tableBlock = block as OcrTableBlock;
        warnings.push(...(tableBlock.readingWarnings??[]).map(message=>'Page '+(pageIndex+1)+': '+message));
        const fallback=!tableBlock.rows?.some(row=>row.cells.length)?recoverOcrTableForInsertion({
          id:tableBlock.id,pageIndex,rect,words:page.words??[],viewportTransform:page.viewportTransform,text:tableBlock.text,
        }):undefined;
        let tableData:NonNullable<WriterElementV2['tableData']>;
        try{
          const imported=importOcrTable(fallback?.block??tableBlock,{viewportTransform:fallback?undefined:page.viewportTransform});
          tableData=imported.data;warnings.push(...(fallback?.warnings??[]),...imported.warnings);
        }catch(cause){
          // Preserve physical cell readings, even if the logical occupancy is too large or inconsistent.
          const rows=tableBlock.rows?.length?tableBlock.rows.map(row=>row.cells.map(cell=>cell.text??'').join('\t')):[tableBlock.text??''];
          tableData={hasHeaderRow:false,columns:[{id:baseId+'-column',label:'',width:Math.max(20,rect.width)}],rows:rows.map((text,i)=>({id:baseId+'-row-'+i,cells:[{id:baseId+'-cell-'+i,text}]}))};
          warnings.push('Page '+(pageIndex+1)+': table retained as editable text because its grid could not be imported: '+String(cause));
        }

        elements.push({
          id: baseId,
          docxOrder:bIdx,
          documentFingerprint: fingerprint,
          ...(page.pageId ? {pageId:page.pageId}:{}),
          pageIndex,
          type: 'tableBox',
          rect: {
            x: rect.x ?? 0,
            y: rect.y ?? 0,
            width: Math.max(20, rect.width ?? 100),
            height: Math.max(20, rect.height ?? 50),
          },
          plainText: tableData.rows.map(r=>r.cells.map(c=>c.text).join('\t')).join('\n'),
          tableData,
          review: {
            status: 'open',
            priority: 'medium',
            category: 'general',
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          style: {
            zIndex: 10,
            fontFamily: 'Aptos',
            fontSize: 10,
          },
          createdAt: timestamp,
          updatedAt: timestamp,
          locked: false,
          hidden: false,
        });
        tableCount++;
      } else {
        if (!includeText) return;

        const plainText = block.type === 'equation'
          ? (block.latexVerified===true&&block.verificationStatus!=='draft'&&block.verificationStatus!=='unverified'?(block.latex??block.text??''):(block.text?.trim()?block.text:(block.latex??'')))
          : (block.text ?? '');

        if (!plainText.trim()) return;
        const verifiedEquation=block.type==='equation'&&block.latexVerified===true&&block.verificationStatus!=='draft'&&block.verificationStatus!=='unverified'&&isLinearSourceEquation(plainText)?plainText:undefined;
        const groupedMath=options.sourceMathGroups?.get(pageIndex)?.get(sourceBlock.id);
        const measuredRaster=rasterMath?.(block);
        const ordinaryMath=groupedMath?.text===plainText?groupedMath:mathProjector?.(block)??(measuredRaster?.text===plainText?measuredRaster:undefined);
        const math=numericFractions?.(block,ordinaryMath)??ordinaryMath;
        if(math!==ordinaryMath)warnings.push('Page '+(pageIndex+1)+': numeric fraction rendered from two agreeing OCR observations. Surrounding OCR literals remain unverified; original reading is retained in source review.');
        if(block.type==='equation'){
          if(verifiedEquation)sourceEquations.set(baseId,verifiedEquation);
          else warnings.push('Page '+(pageIndex+1)+(math?': equation rendered from measured OCR literals; review recognition against source.':': equation retained as editable source text; structured math is not verified or supported.'));
        }
        if(math)sourceMathProjections.set(baseId,math);
        const editorStateJson=sourceTextEditorState(block,plainText,block.type==='heading',leader?.tabPosition);
        elements.push({
          id: baseId,
          docxOrder:bIdx,
          documentFingerprint: fingerprint,
          ...(page.pageId?{pageId:page.pageId}:{}),
          pageIndex,
          type: 'richTextBox',
          rect: {
            x: rect.x ?? 0,
            y: rect.y ?? 0,
            width: Math.max(20, rect.width ?? 100),
            height: Math.max(10, rect.height ?? 20),
          },
          plainText,
          ...(editorStateJson?{editorStateJson}:{}),
          ...(verifiedEquation?{sourceEquationText:verifiedEquation}:{}),
          review: {
            status: 'open',
            priority: 'medium',
            category: 'general',
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          style: {
            zIndex: 10,
            fontFamily: 'Aptos',
            fontSize: block.nativeFontSizePt??11,
 
          },
          createdAt: timestamp,
          updatedAt: timestamp,
          locked: false,
          hidden: false,
        });
        textCount++;
      }
    });
  }

  const sourceTableContinuations=continuations.flatMap(pair=>{
    const previous=elementIds.get(key(pair.previousPage,pair.previousTable)),next=elementIds.get(key(pair.nextPage,pair.nextTable)),caption=elementIds.get(key(pair.nextPage,pair.nextCaption));
    if(!previous||!next||!caption)return [];
    sourceRepeatHeaders.add(previous);sourceRepeatHeaders.add(next);
    return [{previous,next,caption}];
  });
  if(lowConfidenceCount)warnings.push(lowConfidenceCount+' low-confidence block(s) retained as editable text.');
  return {
    elements,
    ...(warnings.length?{warnings:[...new Set(warnings)]}:{}),
    sourceEquations,
    sourceMathProjections,
    sourceRepeatHeaders,
    sourceTableContinuations,
    sourceAlternatives: alternatives,
    pageCount: byIndex.size,
    convertedBlockCount: elements.length,
    tableCount,
    textCount,
  };
}


/** A verified Unicode linear expression can enter Word as an editable math run.
 * Do not claim a structural LaTeX conversion for unknown syntax. */
function isLinearSourceEquation(text:string):boolean{
 return /[=+−×÷≤≥≈∑∫√]/u.test(text)&&/^[\p{L}\p{N}\p{M}\p{Sm} .,:;()%/-]+$/u.test(text)&&!/[\\^_{}\n]/u.test(text);
}
