import type {Command,Table} from './core.js';
import {readWriterTable,buildWriterUpdate,type WriterTableElementPort,type WriterUpdateCommand} from './overlay-sdk.js';
/** The real host owns the element list, document revision and durable history. */
export interface WriterHostPort<E extends WriterTableElementPort> {
 currentElement(id:string):E|undefined;
 currentDocumentFingerprint():string|undefined;
 dispatch(command:WriterUpdateCommand):void|Promise<void>;
}
export interface TableEditDraft {documentFingerprint:string;elementId:string;cellId:string;originalText:string;text:string}
export type DraftResult={kind:'committed'|'unchanged'}|{kind:'recoverable';draft:TableEditDraft;message:string};
/** A pending editor draft may be retained and copied after a document switch;
 * it is never silently applied to a different element or to a newer cell edit. */
export function captureTableDraft(element:WriterTableElementPort,cellId:string,text:string):TableEditDraft{
 const cell=readWriterTable(element).table.cells[cellId];if(!cell)throw Error('Cell no longer exists');return {documentFingerprint:element.documentFingerprint,elementId:element.id,cellId,originalText:cell.text,text};
}
export async function commitTableDraft<E extends WriterTableElementPort>(host:WriterHostPort<E>,draft:TableEditDraft,now:string):Promise<DraftResult>{
 const e=host.currentElement(draft.elementId);const recover=(message:string):DraftResult=>({kind:'recoverable',draft:{...draft},message});
 if(host.currentDocumentFingerprint()!==draft.documentFingerprint||!e||e.documentFingerprint!==draft.documentFingerprint)return recover('Document changed; the pending cell text is retained for recovery.');
 const c=readWriterTable(e).table.cells[draft.cellId];if(!c)return recover('Cell changed or was removed; pending text retained.');
 if(c.text===draft.text)return {kind:'unchanged'};if(c.text!==draft.originalText)return recover('Cell has a newer value; pending text retained.');
 await host.dispatch(buildWriterUpdate(e,{type:'edit',id:draft.cellId,text:draft.text},now).command);return {kind:'committed'};
}
/** Serialize a canonical snapshot using host metadata, not the lossy legacy projection. */
export function canonicalWriterSnapshot<E extends WriterTableElementPort>(element:E):E&{tableProData:Table}{return {...structuredClone(element),tableProData:readWriterTable(element).table};}
/** A single host command for any structural edit, without a standalone history manager. */
export function prepareWriterTableCommand(element:WriterTableElementPort,command:Command,now:string):WriterUpdateCommand{return buildWriterUpdate(element,command,now).command;}
