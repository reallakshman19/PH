import type {SourceMathProjection} from '../../document-source/nativeMathProjection';
import { applySourceBlockLayout,type SourceBlockRect } from './docx/sourceBlockLayout';
import { prepareSourceLayoutFonts } from './docx/sourceTableLineBoxes';
import { throwIfAborted } from '../../cancellation/operationCancellation';
import type { WriterPageSetupV2 } from '../types';
import type {
  WriterDocumentMetaV2,
  WriterElementV2,
} from '../types';
import type { WriterAssetRecordV2 } from '../persistence/indexedDbWriterStore';
import { writerElementsToPortableBlocksAsync } from './docx/writerElementsToPortableBlocks';
import { buildWriterDocxDocument } from './docx/buildWriterDocxDocument';
import { createWriterDocxAssetResolver } from './docx/writerDocxAssetResolver';
import { reflowContinuedSourceTables,type SourceTableContinuation } from './docx/reflowContinuedSourceTables';
import { DOCX_MIME } from './docx/docxUnits';
import type {
  WriterDocxExportDiagnostic,
  WriterDocxPortableBlockResult,
} from './docx/types';

export interface WriterDocxExporterInput {
  elements: WriterElementV2[];
  assets?: WriterAssetRecordV2[];
  title?: string;
  documentMeta?: WriterDocumentMetaV2 | null;
  /** Explicit physical page scope for a reconstructed source document. */
  sourcePageCount?:number;
  /** Source flow only: attach a logical boundary to the next editable text. */
  sourceFlowBoundaries?:boolean;
  sourcePageSetups?: readonly (WriterPageSetupV2 | undefined)[];
  sourceRects?:ReadonlyMap<string,SourceBlockRect>;
  sourceEquations?: ReadonlyMap<string,string>;
  sourceMathProjections?:ReadonlyMap<string,SourceMathProjection>;
  /** Export-only figure relationship; the caption retains its own styled paragraph. */
  sourceCaptionedImages?:ReadonlySet<string>;
  sourceRepeatHeaders?:ReadonlySet<string>;
  sourceTableContinuations?:readonly SourceTableContinuation[];
  sourceContinuationCaptionsOutsideTable?:boolean;
  signal?: AbortSignal;
}

export interface WriterDocxExporterResult {
  bytes: Uint8Array;
  mimeType: typeof DOCX_MIME;
  diagnostics: WriterDocxExportDiagnostic[];
  blockResult: WriterDocxPortableBlockResult;
  exportedElementCount: number;
  skippedHiddenElementCount: number;
  fatal: boolean;
  joinedSourceContinuations?:number;
}

export async function exportWriterDocx(
  input: WriterDocxExporterInput,
): Promise<WriterDocxExporterResult> {
  throwIfAborted(input.signal,'project Word document');
  const blockResult = await writerElementsToPortableBlocksAsync(input.elements,
    input.documentMeta?.mode === 'blankDocument' ? input.documentMeta.pageCount : undefined,input.sourcePageCount,input.signal);

  const prepared=blockResult.blocks.map(block=>{
    if(block.type==='image'&&block.elementId&&input.sourceCaptionedImages?.has(block.elementId))return {...block,keepWithSourceCaption:true};
    if(block.type==='table'&&block.elementId&&input.sourceRepeatHeaders?.has(block.elementId)&&block.rows.length){
      return {...block,rows:block.rows.map((row,i)=>i===0?{...row,repeatHeader:true,cantSplit:true,keepWithNext:true}:row)};
    }
    return block;
  });
  const reflow=input.sourceTableContinuations?.length&&!input.sourcePageSetups?reflowContinuedSourceTables(prepared,input.sourceTableContinuations,input.sourceContinuationCaptionsOutsideTable):{blocks:prepared,joined:0};
  // Bind witnessed math before typography so a measured line reflow cannot
  // invalidate a valid literal span. The existing renderer still rechecks it.
  const semanticBlocks=reflow.blocks.map(block=>{
    const equationText=block.elementId?input.sourceEquations?.get(block.elementId):undefined;
    if(block.type!=='paragraph')return block;
    const text=block.children.map(run=>run.text).join('');
    if(equationText&&text===equationText)return {...block,equationText};
    const math=block.elementId?input.sourceMathProjections?.get(block.elementId):undefined;
    return math&&text===math.text?{...block,sourceMath:math}:block;
  });
  const loadedFonts=input.sourcePageSetups&&input.sourceRects?await prepareSourceLayoutFonts(semanticBlocks):undefined;
  const blocks=(()=>{
    try{
      throwIfAborted(input.signal,'measure Word source fonts');
      return input.sourcePageSetups&&input.sourceRects?applySourceBlockLayout(semanticBlocks,input.sourceRects,input.sourcePageSetups,loadedFonts?.families):semanticBlocks;
    }finally{loadedFonts?.release();}
  })();
  const documentResult = await buildWriterDocxDocument({
    blocks,
    assets: createWriterDocxAssetResolver(input.assets),
    title: input.title,
    pageSetup: input.documentMeta?.pageSetup,
    sourcePageSetups: input.sourcePageSetups,
    sourceFlowBoundaries:input.sourceFlowBoundaries,
    sourceFlowImageRects:!input.sourcePageSetups&&input.sourceFlowBoundaries?input.sourceRects:undefined,
    signal: input.signal,
  });

  const diagnostics:WriterDocxExportDiagnostic[] = [
    ...(input.sourceTableContinuations?.length?[{level:'info' as const,code:'UNSUPPORTED_DOCX_FEATURE' as const,message:'Reflowed '+reflow.joined+' of '+input.sourceTableContinuations.length+' explicit table continuation(s); incompatible fragments remain separate.'}]:[]),
    ...(loadedFonts?.warnings??[]).map(message=>({level:'warning' as const,code:'UNSUPPORTED_DOCX_FEATURE' as const,message})),
    ...blockResult.diagnostics,
    ...documentResult.diagnostics,
  ];

  const fatal = blockResult.fatal
    || diagnostics.some((diagnostic) => diagnostic.level === 'error');

  return {
    bytes: documentResult.bytes,
    mimeType: DOCX_MIME,
    diagnostics,
    blockResult:{...blockResult,blocks},
    exportedElementCount: blockResult.exportedElementCount,
    skippedHiddenElementCount: blockResult.skippedHiddenElementCount,
    fatal,
    joinedSourceContinuations:reflow.joined,
  };
}
