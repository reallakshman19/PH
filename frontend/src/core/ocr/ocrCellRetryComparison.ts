/** Evidence from a completed, explicitly requested cell retry. No inferred
 * blank, ranking, normalization or automatic selection. One latest result
 * per engine/mode; the source reading remains separate from this comparison. */
export interface CellRetryObservation {
 engine:string;
 segmentation:string;
 text?:string;
}
export function recordCellRetryObservation(previous:readonly CellRetryObservation[],next:CellRetryObservation):CellRetryObservation[]{
 const observation={...next,text:next.text?.trim()?next.text:undefined};
 const index=previous.findIndex(p=>p.engine===next.engine&&p.segmentation===next.segmentation);
 if(index<0)return [...previous,observation];
 return previous.map((p,i)=>i===index?observation:p);
}
