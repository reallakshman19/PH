import {create} from 'zustand';
import type {ScaleCalibration,DimensionUnit} from '../annotations/calibration';
import {getDocumentSessionGeneration,useSessionStore} from '../session/store';
import {parseCadEdits,type CadPathEdit} from '../cad-geometry/cadProjectCodec';

export interface CadSheet {
  id:string;
  title:string;
  width:number;
  height:number;
  calibration:ScaleCalibration;
  grid:boolean;
  snap:boolean;
}
export interface StandaloneCadFile {
  format:'pdfhub-cad';
  version:1;
  sheet:CadSheet;
  entities:CadPathEdit[];
}
export const useStandaloneCad = create<{generation:number;sheet:CadSheet|null}>(()=>({generation:-1,sheet:null}));
/** Subscribe to current document ownership without coupling shell routing to PDF internals. */
export function useActiveStandaloneCad():CadSheet|null{
  const generation=useSessionStore(getDocumentSessionGeneration);
  return useStandaloneCad(s=>s.generation===generation?s.sheet:null);
}
export function activeCadSheet():CadSheet|null {
  const state=useStandaloneCad.getState(),session=useSessionStore.getState();
  return state.generation===getDocumentSessionGeneration()&&!session.workingBytes&&!session.originalBytes&&!session.activeRevisionId?state.sheet:null;
}
/** The Open replacement choice shares the existing standalone drawing save/download flow. */
export function confirmStandaloneCadDiscard():boolean {
  return window.confirm('Discard the current CAD drawing and open another file? Choose Cancel to keep editing or use Save CAD drawing first.');
}
export function parseStandaloneCad(value:unknown):StandaloneCadFile {
  if(!value||typeof value!=='object')throw Error('Invalid CAD drawing.');
  const row=value as Partial<StandaloneCadFile>,s=row.sheet;
  if(row.format!=='pdfhub-cad'||row.version!==1||!s||typeof s.id!=='string'||!s.id||
    typeof s.title!=='string'||!s.title.trim()||s.title.length>120||
    ![s.width,s.height].every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=144&&n<=2400)||
    typeof s.grid!=='boolean'||typeof s.snap!=='boolean'||!s.calibration||
    !(['mm','cm','m','in','ft'] as DimensionUnit[]).includes(s.calibration.unit)||
    !(typeof s.calibration.scaleRatio==='number'&&Number.isFinite(s.calibration.scaleRatio)&&s.calibration.scaleRatio>0)||
    !Number.isInteger(s.calibration.precision)||s.calibration.precision<0||s.calibration.precision>8)
    throw Error('Invalid CAD sheet settings.');
  return {format:'pdfhub-cad',version:1,sheet:{id:s.id,title:s.title,width:s.width,height:s.height,
    grid:s.grid,snap:s.grid&&s.snap,calibration:{...s.calibration}},entities:parseCadEdits(row.entities,3,true)};
}
export function makeStandaloneCad(sheet:CadSheet,entities:readonly CadPathEdit[]):StandaloneCadFile {
  return parseStandaloneCad({format:'pdfhub-cad',version:1,sheet,entities});
}
