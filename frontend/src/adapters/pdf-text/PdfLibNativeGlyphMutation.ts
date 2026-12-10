import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { getExistingTextPageProgram } from '@/core/existing-text/existingTextPageProgram';
import { decodeExistingTextString, existingTextCodeWidth } from '@/core/existing-text/fontDecoding';
import { clipPolygon, selectionPolygonContains } from '@/core/existing-text/nativeSelectionGeometry';
import { buildGlyphOwnership, pageDeltaToText, planGlyphMutation,
  type GlyphTextState, type GlyphPiece, type ShowPiece, type GlyphRange, type GlyphMutation } from '@/core/existing-text/nativeGlyphMutation';
import { nativeTextSourceKey, nativeTextSpanId, physicalNativeTextSource } from '@/core/existing-text/nativeTextSourceCatalog';
import type { ExistingTextSpan } from '@/core/existing-text/types';
import type { ExistingTextContentStreamReadResult } from '@/core/existing-text/provenanceTypes';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { byteSite, formInvocationPath, visitNativeFormScopes, type ByteSite, type Clip, type FormLink } from './nativeFormScopes';
import { existingTextFontBox } from './PdfLibExistingTextFont';
import { extractResourceFonts } from './PdfLibFontExtractor';
import { applyExistingFormTextPlan } from './PdfLibExistingTextForms';
import { readExistingTextPageContentStreamsFromDocument } from './PdfLibExistingTextContentStreams';
import { planScopedRowSlots } from '@/core/existing-text/scopedRowSlots';
import { resolveScopedFormRowSource } from './scopedFormRows';
import { installNativePageContentPatch } from './PdfLibExistingTextReplacement';

type Doc = import('pdf-lib').PDFDocument;
type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Program = NonNullable<ReturnType<typeof getExistingTextPageProgram>>;
type Candidate = Program['shows'][number];
type Resolved = { content: ExistingTextContentStreamReadResult; program: Program; candidate: Candidate; leaf: ByteSite; links: FormLink[]; clips: Clip[]; resources: import('pdf-lib').PDFDict | undefined };
export type NativeGlyphEdit =
  | { kind: 'move'; dxPage: number; dyPage: number }
  | { kind: 'resize'; scaleX: number; scaleY: number }
  | { kind: 'delete' }
  | { kind: 'replace'; text: string };
export interface NativeGlyphEditIntent {
  currentRevisionId: string; span: ExistingTextSpan; range: GlyphRange; edit: NativeGlyphEdit; signal?: AbortSignal;
}
function resolve(document: Doc, lib: Lib, span: ExistingTextSpan, revision: string, signal?: AbortSignal): Resolved {
  throwIfAborted(signal, 'resolve native glyph occurrence');
  const bound = span.nativeSource;
  if (!bound || span.nativeRow || bound.revisionId !== revision || span.revisionId !== revision ||
      bound.pageId !== span.pageId || bound.pageIndex !== span.pageIndex || span.id !== nativeTextSpanId(bound))
    throw Error('Select a current physical PDF text show.');
  const root = readExistingTextPageContentStreamsFromDocument(document, span.pageIndex, lib, signal);
  const program = getExistingTextPageProgram(root);
  if (!program) throw Error('The source text program could not be read.');
  const matches: Resolved[] = [];
  const page=document.getPage(span.pageIndex), crop=page.getCropBox(), media=page.getMediaBox();
  const pageClip: Clip={transform:[1,0,0,1,0,0],box:[Math.max(crop.x,media.x),Math.max(crop.y,media.y),
    Math.min(crop.x+crop.width,media.x+media.width),Math.min(crop.y+crop.height,media.y+media.height)]};
  function collect(content: ExistingTextContentStreamReadResult, program: Program, links: FormLink[], clips: Clip[], resources?: import('pdf-lib').PDFDict) {
    const path = links.length ? formInvocationPath(links) : undefined;
    for (const candidate of program.shows) {
      const record = physicalNativeTextSource(content, program, candidate);
      if (!record || nativeTextSourceKey({revisionId:revision,pageId:span.pageId,pageIndex:span.pageIndex,
        streamIndex:record.stream.streamIndex,streamRef:record.stream.streamRef,operatorIndex:record.operatorIndex,
        operatorStart:record.operatorStart,operatorEnd:record.operatorEnd, ...(path ? {formPath:path} : {})}) !== nativeTextSourceKey(bound!)) continue;
      if (candidate.text !== span.text || !candidate.renderMatrix.every((n,i)=>n===span.transform[i])) continue;
      const placement = candidate.placement;
      const operation = placement && program.operations[placement.operationIndex];
      if (!operation || operation.rawStart === undefined || operation.rawEnd === undefined) continue;
      const leaf = byteSite(content, program, operation.rawStart, operation.rawEnd);
      if (leaf) matches.push({content,program,candidate,leaf,links,clips,resources});
    }
  }
  if (bound.formPath) visitNativeFormScopes(document,lib,root,({content,program,links,clips,resources})=>collect(content,program,links,clips,resources),signal);
  else collect(root,program,[],[pageClip],page.node.Resources());
  if (matches.length !== 1) throw Error('The exact PDF glyph owner changed or is unavailable.');
  return matches[0];
}
function inventory(source: Resolved, lib: Lib) {
  const {candidate,program,content} = source;
  const p = candidate.placement;
  const decoder = content.fontDecoders?.[candidate.provenance.fontResourceName];
  if (!p || !decoder || p.formEffectsUnresolved || p.renderingMode !== 0 || p.textSpaceAdvance === null)
    throw Error('This text state requires the existing alternative edit route.');
  const operation = program.operations[p.operationIndex];
  const operand = operation.operands[0];
  const items = operation.operator === 'Tj' && operation.operands.length === 1 ? [operand] :
    operation.operator === 'TJ' && operation.operands.length === 1 && operand?.kind === 'array' ? operand.items : undefined;
  if (!items) throw Error('This source show uses a different native text operation.');
  const pieces: ShowPiece[] = [];
  for (const [operandIndex,item] of items.entries()) {
    if (item.kind === 'number') { pieces.push({kind:'adjust',value:item.value}); continue; }
    if (item.kind !== 'literal-string' && item.kind !== 'hex-string') throw Error('Unknown text operand.');
    const decoded = decodeExistingTextString(item.bytes,decoder);
    if (!decoded) throw Error('The font code is not decodable.');
    for (const [index,code] of decoded.codes.entries()) {
      const width = existingTextCodeWidth(decoder,code), text = decoder.toUnicode.get(code);
      if (width === null || text === undefined) throw Error('The physical glyph metric is unknown.');
      pieces.push({kind:'glyph',code,text,width,operandIndex,byteStart:index*decoder.codeBytes,byteEnd:(index+1)*decoder.codeBytes});
    }
  }
  // The candidate provenance matrix already includes the leading TJ shift and CTM,
  // but not Ts. Recover original rise from the actual render origin.
  const m = candidate.provenance.textMatrix, r = candidate.renderMatrix;
  const [,rise] = pageDeltaToText([r[4]-m[4],r[5]-m[5]],m);
  const state: GlyphTextState = {fontToken:lib.PDFName.of(candidate.provenance.fontResourceName).toString(),
    codeBytes:decoder.codeBytes,fontSize:p.textSpaceFontSize,horizontalScale:p.horizontalFontSize/p.textSpaceFontSize,
    charSpacing:p.charSpacing,wordSpacing:p.wordSpacing,rise};
  const owned = buildGlyphOwnership(pieces,state);
  if (owned.text !== candidate.text || Math.abs(owned.advance-p.textSpaceAdvance)>1e-7*Math.max(1,Math.abs(p.textSpaceAdvance)))
    throw Error('The physical glyph inventory disagrees with the source cursor.');
  return {pieces,state,owned};
}
/** Every returned cluster is revision/occurrence scoped. Operand offsets are decoded bytes. */
export function inspectNativeGlyphSelection(document: Doc, lib: Lib, span: ExistingTextSpan, currentRevisionId: string, signal?: AbortSignal) {
  const source=resolve(document,lib,span,currentRevisionId,signal);
  const {owned}=inventory(source,lib);
  return {source:span.nativeSource!, ...owned};
}
/** Use only uniquely mapped, actually observed codes in this physical source show.
 * The existing donor/font recovery route remains available for other replacement characters. */
function observedReplacement(text: string, pieces: readonly ShowPiece[], bytes: number): GlyphPiece[] {
  const byText = new Map<string,Map<number,GlyphPiece>>();
  for (const p of pieces) if (p.kind==='glyph') {
    let codes=byText.get(p.text); if(!codes){codes=new Map();byText.set(p.text,codes);} codes.set(p.code,p);
  }
  const keys=[...byText.keys()].sort((a,b)=>b.length-a.length);
  const result: GlyphPiece[]=[];
  for (let offset=0;offset<text.length;) {
    const key=keys.find(k=>text.startsWith(k,offset));
    const codes=key && byText.get(key);
    if (!key || !codes || codes.size!==1) throw Error('Replacement requires the existing font recovery route.');
    const glyph=codes.values().next().value!;
    result.push({...glyph,operandIndex:0,byteStart:result.length*bytes,byteEnd:(result.length+1)*bytes}); offset+=key.length;
  }
  return result;
}
/** Common physical mutation entry point for direct-page and nested Form shows.
 * It mutates only the caller's private working document; caller owns the transaction and save. */
function prepareGlyphEdit(document: Doc, lib: Lib, input: NativeGlyphEditIntent, resolved?: Resolved) {
  const {span,range,edit,signal}=input;
  const source=resolved??resolve(document,lib,span,input.currentRevisionId,signal);
  const {pieces,state,owned}=inventory(source,lib);
  let mutation: GlyphMutation;
  if (edit.kind==='move') {
    const [dx,dy]=pageDeltaToText([edit.dxPage,edit.dyPage],source.candidate.provenance.textMatrix);
    mutation={kind:'move',dx,dy};
  } else if (edit.kind==='replace') mutation={kind:'replace',replacement:observedReplacement(edit.text,pieces,state.codeBytes)};
  else mutation=edit;
  const plan=planGlyphMutation(pieces,state,range,span.text,mutation);
  const warnings=movementAdvisories(source,lib,owned,plan.selected,mutation);
  return {source,plan,warnings};
}

/** Entire scoped row, one private Form installation. Plan all physical
 * slots against original offsets before publishing any rewritten bytes. */
function applyScopedRowGlyphMutation(document: Doc, lib: Lib, input: NativeGlyphEditIntent) {
  const {span,range,edit,signal}=input;
  if(range.start!==0 || range.end!==span.text.length) throw Error('Select a complete Form row for this operation.');
  const {spans:runs,scope,records}=resolveScopedFormRowSource(document,lib,span,input.currentRevisionId,signal);
  const members=span.nativeRow!;
  const replacement=edit.kind==='replace'?edit.text:undefined;
  if(edit.kind==='resize') throw Error('Use the existing semantic frame resize for a multi-show row.');
  const slots=planScopedRowSlots(span.text,members.map(member=>member.range),replacement);
  const prepared=slots.map(slot=>{
    const run=runs[slot.index];
    const local:NativeGlyphEdit=edit.kind==='replace'?{kind:'replace',text:slot.replacement!}:edit;
    const candidate=records[slot.index].candidate;
    const operation=candidate.placement && scope.program.operations[candidate.placement.operationIndex];
    const leaf=operation?.rawStart!==undefined && operation.rawEnd!==undefined
      ? byteSite(scope.content,scope.program,operation.rawStart,operation.rawEnd):undefined;
    if(!leaf)throw Error('The selected physical show changed.');
    return prepareGlyphEdit(document,lib,{...input,span:run,range:{start:0,end:run.text.length},edit:local},
      {content:scope.content,program:scope.program,candidate,leaf,links:scope.links,clips:scope.clips,resources:scope.resources});
  });
  if(!prepared.length) return {expectedAfter:span.text,sourceAdvance:0,warnings:[]};
  const {leaf,links}=prepared[0].source;
  if(!links.length || prepared.some(p=>p.source.leaf.stream.streamRef!==leaf.stream.streamRef ||
     p.source.links.length!==links.length))throw Error('The selected row crosses source streams.');
  throwIfAborted(signal,'apply native Form row mutation');
  applyExistingFormTextPlan({document,lib,leaf,links,patches:prepared.map(({source,plan})=>({
    start:source.leaf.start,end:source.leaf.end,bytes:new TextEncoder().encode(plan.payload),
  }))},span.pageIndex,signal);
  return {expectedAfter:edit.kind==='delete'?'':replacement??span.text,
    sourceAdvance:prepared.reduce((n,p)=>n+p.plan.sourceAdvance,0),
    warnings:[...new Set(prepared.flatMap(p=>p.warnings))]};
}

export function applyNativeGlyphMutationToDocument(document: Doc, lib: Lib, input: NativeGlyphEditIntent) {
  const {span,signal}=input;
  if(span.nativeRow && span.nativeSource?.formPath) return applyScopedRowGlyphMutation(document,lib,input);
  const {source,plan,warnings}=prepareGlyphEdit(document,lib,input);
  throwIfAborted(signal,'apply native glyph mutation');
  const {leaf,links}=source;
  if (links.length) applyExistingFormTextPlan({document,lib,leaf,links,payload:plan.payload},span.pageIndex,signal);
  else installNativePageContentPatch(document,lib,{pageIndex:span.pageIndex,streamIndex:leaf.stream.streamIndex,
    streamRef:leaf.stream.streamRef,decoded:leaf.stream.decodedBytes,start:leaf.start,end:leaf.end,bytes:new TextEncoder().encode(plan.payload),signal});
  return {expectedAfter:plan.expectedAfter,sourceAdvance:plan.sourceAdvance,warnings};
}

/** Conservative font-wide bounds, evaluated against actual known clip stack.
 * Warn (do not rewrite/expand clipping and do not block the native operation). */
function movementAdvisories(source: Resolved,lib: Lib, owned: ReturnType<typeof buildGlyphOwnership>,
  selected: ReturnType<typeof planGlyphMutation>['selected'],mutation: GlyphMutation): string[] {
  if (mutation.kind!=='move' && mutation.kind!=='resize') return [];
  const {candidate,resources,clips}=source;
  const font=resources && extractResourceFonts(resources,lib).get(candidate.provenance.fontResourceName);
  const box=font && existingTextFontBox(font,lib);
  if (!box) return ['Native text geometry changed; font ink bounds could not be verified against the source clip.'];
  const first=owned.glyphs[0].origin, anchor=selected[0].origin;
  const [a,b,c,d,e,f]=candidate.renderMatrix, [u,v,w,z]=candidate.provenance.textMatrix;
  const sx=mutation.kind==='resize'?mutation.scaleX:1, sy=mutation.kind==='resize'?mutation.scaleY:1;
  const dx=mutation.kind==='move'?mutation.dx:0, dy=mutation.kind==='move'?mutation.dy:0;
  const points=selected.flatMap(g=>[box[0],box[2]].flatMap(x=>[box[1],box[3]].map(y=>{
    const local=anchor-first+(g.origin-anchor)*sx+dx;
    return [e+u*local+w*dy+a*x*sx/1000+c*y*sy/1000,
      f+v*local+z*dy+b*x*sx/1000+d*y*sy/1000] as const;
  })));
  for (const clip of clips) {
    const poly=clipPolygon(clip);
    if (!poly) return ['Native text geometry changed; a source clipping boundary could not be verified.'];
    if (!points.every(([x,y])=>selectionPolygonContains(poly,x,y)))
      return ['Moved or resized glyphs may be clipped by the original PDF boundary; source clipping is preserved.'];
  }
  return [];
}
