import { buildScopedNativeTextRowItems, nativeTextRowId } from '@/core/existing-text/nativeTextRows';
import { listScopedNativeTextSourceItems, nativeTextSourceKey, physicalNativeTextSource, type NativeTextSourceRecord } from '@/core/existing-text/nativeTextSourceCatalog';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import type { ExistingTextSpan, ExistingTextPageContext } from '@/core/existing-text/types';
import type { ExistingTextContentStreamReadResult } from '@/core/existing-text/provenanceTypes';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { formInvocationPath, visitNativeFormScopes, type FormScope } from './nativeFormScopes';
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
export function resolveScopedFormRowSource(document: Doc, lib: Lib, row: ExistingTextSpan, revision: string, signal?: AbortSignal, rootInput?: ExistingTextContentStreamReadResult) {
  if (!row.nativeRow || !row.nativeSource?.formPath || row.revisionId !== revision ||
      row.id !== nativeTextRowId(row.nativeRow)) throw Error('The selected Form row changed.');
  const root = rootInput ?? readExistingTextPageContentStreamsFromDocument(document,row.pageIndex,lib,signal);
  if(root.pageIndex!==row.pageIndex)throw Error('The selected Form row changed.');
  const context = {revisionId:revision,pageId:row.pageId,pageIndex:row.pageIndex};
  const matches: { scope: FormScope; spans: ExistingTextSpan[]; records: NativeTextSourceRecord[] }[] = [];
  visitNativeFormScopes(document,lib,root,scope=>{
    const path=formInvocationPath(scope.links);
    const expected=row.nativeSource!.formPath!;
    if(path.length!==expected.length||!path.every((link,i)=>link.streamIndex===expected[i].streamIndex&&
      link.streamRef===expected[i].streamRef&&link.operandStart===expected[i].operandStart&&link.formName===expected[i].formName))return;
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
    const recordsByKey=new Map<string,NativeTextSourceRecord>();
    for(const candidate of scope.program.shows){
      const record=physicalNativeTextSource(scope.content,scope.program,candidate);
      if(record){const key=nativeTextSourceKey({...context,streamIndex:record.stream.streamIndex,
        streamRef:record.stream.streamRef,operatorIndex:record.operatorIndex,operatorStart:record.operatorStart,
        operatorEnd:record.operatorEnd,formPath:path});
        if(recordsByKey.has(key))throw Error('Ambiguous physical Form text show.');
        recordsByKey.set(key,record);
      }
    }
    const records=spans.map(span=>{
      const record=recordsByKey.get(nativeTextSourceKey(span.nativeSource!));
      if(!record)throw Error('The selected Form row member changed.');
      return record;
    });
    matches.push({scope,spans,records});
  },signal);
  if(matches.length!==1)throw Error('The selected Form row changed or is ambiguous.');
  return matches[0];
}

export function resolveScopedFormRow(document:Doc,lib:Lib,row:ExistingTextSpan,revision:string,signal?:AbortSignal) {
  return resolveScopedFormRowSource(document,lib,row,revision,signal).spans;
}
