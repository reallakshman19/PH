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
  sourcePageSetups?: readonly (WriterPageSetupV2 | undefined)[];
  sourceEquations?: ReadonlyMap<string,string>;
  sourceRepeatHeaders?:ReadonlySet<string>;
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
}

export async function exportWriterDocx(
  input: WriterDocxExporterInput,
): Promise<WriterDocxExporterResult> {
  throwIfAborted(input.signal,'project Word document');
  const blockResult = await writerElementsToPortableBlocksAsync(input.elements,
    input.documentMeta?.mode === 'blankDocument' ? input.documentMeta.pageCount : undefined,input.sourcePageCount,input.signal);

  const blocks=blockResult.blocks.map(block=>{
    if(block.type==='table'&&block.elementId&&input.sourceRepeatHeaders?.has(block.elementId)&&block.rows.length){
      return {...block,rows:block.rows.map((row,i)=>i===0?{...row,repeatHeader:true,cantSplit:true,keepWithNext:true}:row)};
    }
    return block;
  });
  const documentResult = await buildWriterDocxDocument({
    blocks: blocks.map(block=>{
      const equationText=block.elementId?input.sourceEquations?.get(block.elementId):undefined;
      return block.type==='paragraph'&&equationText&&block.children.map(run=>run.text).join('')===equationText?{...block,equationText}:block;
    }),
    assets: createWriterDocxAssetResolver(input.assets),
    title: input.title,
    pageSetup: input.documentMeta?.pageSetup,
    sourcePageSetups: input.sourcePageSetups,
    signal: input.signal,
  });

  const diagnostics = [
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
  };
}
