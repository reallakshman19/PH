import { buildScopedNativeTextRowItems, nativeTextRowId } from '@/core/existing-text/nativeTextRows';
import { listScopedNativeTextSourceItems, nativeTextSourceKey } from '@/core/existing-text/nativeTextSourceCatalog';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import type { ExistingTextSpan, ExistingTextPageContext } from '@/core/existing-text/types';
import type { ExistingTextContentStreamReadResult } from '@/core/existing-text/provenanceTypes';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { formInvocationPath, visitNativeFormScopes } from './nativeFormScopes';
import { readExistingTextPageContentStreamsFromDocument } from './PdfLibExistingTextContentStreams';

type Doc = import('pdf-lib').PDFDocument;
type Lib = Awaited<ReturnType<typeof pdfLib>>;
export function listScopedFormRows(document: Doc, lib: Lib, root: ExistingTextContentStreamReadResult, context: ExistingTextPageContext) {
  const rows: ExistingTextSpan[] = [];
  visitNativeFormScopes(document, lib, root, scope => {
    const path = formInvocationPath(scope.links);
    for (const row of buildScopedNativeTextRowItems(scope.content, context, scope.program, path)) {
      if (!row.nativeRow) continue;
      rows.push(buildExistingTextSpan(context, { ...row, nativeSelectionClips: scope.clips.map(clip => ({
        transform: [...clip.transform], box: [...clip.box],
      })) }));
    }
  });
  return rows;
}

/** Canonical membership comes from the live physical scope, never supplied
 * string similarity. No row can span distinct Do invocations. */
export function resolveScopedFormRow(document: Doc, lib: Lib, row: ExistingTextSpan, revision: string, signal?: AbortSignal) {
  if (!row.nativeRow || !row.nativeSource?.formPath || row.revisionId !== revision ||
      row.id !== nativeTextRowId(row.nativeRow)) throw Error('The selected Form row changed.');
  const root = readExistingTextPageContentStreamsFromDocument(document,row.pageIndex,lib,signal);
  const context = {revisionId:revision,pageId:row.pageId,pageIndex:row.pageIndex};
  const matches: { spans: ExistingTextSpan[]; row: ExistingTextSpan }[] = [];
  visitNativeFormScopes(document,lib,root,scope=>{
    const path=formInvocationPath(scope.links);
    const canonical=buildScopedNativeTextRowItems(scope.content,context,scope.program,path)
      .find(item=>item.nativeRow && nativeTextRowId(item.nativeRow)===row.id);
    if (!canonical || canonical.text!==row.text || canonical.width!==row.advanceWidthPt ||
        canonical.height!==row.sourceHeightPt || !canonical.transform.every((v,i)=>v===row.transform[i]) ||
        nativeTextSourceKey(canonical.nativeSource!)!==nativeTextSourceKey(row.nativeSource!)) return;
    const runs=listScopedNativeTextSourceItems(scope.content,scope.program,context,{formPath:path,includeWhitespace:true});
    const byKey=new Map(runs.map(run=>[nativeTextSourceKey(run.nativeSource!),run]));
    const spans=canonical.nativeRow!.map(member=>{
      const run=byKey.get(nativeTextSourceKey(member.source));
      if(!run || run.text!==row.text.slice(member.range.start,member.range.end))throw Error('The selected Form row member changed.');
      return buildExistingTextSpan(context,run);
    });
    matches.push({spans,row:buildExistingTextSpan(context,canonical)});
  },signal);
  if(matches.length!==1)throw Error('The selected Form row changed or is ambiguous.');
  return matches[0].spans;
}
