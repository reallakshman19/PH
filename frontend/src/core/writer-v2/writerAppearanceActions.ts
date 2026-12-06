import {prepareIndependentObjectChanges,summarizeObjectWarnings} from '../cad-geometry/objectOperations';
import { useWriterV2Store } from './writerV2Store';
import { dispatchDurableWriterHelperLatest } from './durableWriterHelperDispatch';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent } from '../session/mutationOwner';
import { captureWriterAppearance, matchesWriterAppearance, planWriterAppearance } from './writerAppearance';
import { useAppearancePreferences } from '../appearance-tools/preferences';
import { useMatchProperties } from '../appearance-tools/interactionState';
import type { AppearanceSnapshot } from '../appearance-tools/contracts';
import type { WriterSelectionActionResult } from './writerSelectionActions';

export function writerAppearanceSource(){
  const s=useWriterV2Store.getState();
  return s.elements.find(e=>e.id===(s.activeId??s.selectedIds[0])&&s.selectedIds.includes(e.id)&&!e.hidden);
}
export function copyWriterAppearance():WriterSelectionActionResult{
  const item=writerAppearanceSource();
  if(!item)return {changed:false,ids:[],message:'Select a Writer object.'};
  useMatchProperties.setState({clipboard:captureWriterAppearance(item)});
  return {changed:true,ids:[item.id],message:'Writer appearance copied.'};
}
export async function applyWriterAppearance(source:AppearanceSnapshot|null|undefined,excludeId?:string):Promise<WriterSelectionActionResult>{
  if(!source)return {changed:false,ids:[],message:'No appearance copied.'};
  const owner=captureDocumentMutationOwner();
  const initial=useWriterV2Store.getState(), ids=new Set(initial.selectedIds);
  const fields=useAppearancePreferences.getState().matchFields;
  let affected:string[]=[],warnings:string[]=[];
  const result=await dispatchDurableWriterHelperLatest('Match Writer appearance',state=>{
    if(!isDocumentMutationOwnerCurrent(owner)||state.currentDocumentFingerprint!==initial.currentDocumentFingerprint)return null;
    const prepared=prepareIndependentObjectChanges(state.elements.filter(element=>ids.has(element.id)&&element.id!==excludeId&&state.editingId!==element.id),element=>element.id,element=>{
      const patch=planWriterAppearance(source,element,fields);
      return patch?{id:element.id,patch}:undefined;
    });
    const updates=prepared.changes;warnings=prepared.warnings;
    affected=updates.map(u=>u.id);
    return updates.length?{type:'BATCH_UPDATE_WRITER_ELEMENTS',updates}:null;
  });
  return {changed:result.changed,ids:result.changed?affected:[],message:(result.changed?`Applied appearance to ${affected.length} Writer object(s).`:'No compatible changes. Finish active text editing before applying object typography.')+summarizeObjectWarnings(warnings)};
}
export function selectSimilarWriterAppearance(scope:'page'|'document'|'selection'='page'):WriterSelectionActionResult{
  const source=writerAppearanceSource(),state=useWriterV2Store.getState(),settings=useAppearancePreferences.getState();
  if(!source)return {changed:false,ids:[],message:'Select a Writer source object.'};
  const snapshot=captureWriterAppearance(source);
  const selected=new Set(state.selectedIds);
  const ids=state.elements.filter(e=>!e.hidden&&e.documentFingerprint===source.documentFingerprint
    &&(scope==='document'||(scope==='selection'?selected.has(e.id):e.pageIndex===source.pageIndex))
    &&(!settings.sameType||e.type===source.type)&&matchesWriterAppearance(snapshot,e,settings.criteria,settings.sameType)).map(e=>e.id);
  state.dispatchWriterCommand({type:'SET_WRITER_SELECTION',ids});
  return {changed:ids.length>0,ids,message:`Selected ${ids.length} similar Writer object(s).`};
}
