import { newChartDraft, type ChartDraft } from './manualChart';
export type ChartHistory={past:ChartDraft[];present:ChartDraft;future:ChartDraft[]};
export const newChartHistory=():ChartHistory=>({past:[],present:newChartDraft(),future:[]});
export function commitChart(h:ChartHistory,update:ChartDraft|((d:ChartDraft)=>ChartDraft)):ChartHistory{
 const next=typeof update==='function'?update(h.present):update;
 if(next===h.present)return h;
 return {past:[...h.past.slice(-39),h.present],present:next,future:[]};
}
export function undoChart(h:ChartHistory):ChartHistory{
 if(!h.past.length)return h;
 return {past:h.past.slice(0,-1),present:h.past[h.past.length-1],future:[h.present,...h.future]};
}
export function redoChart(h:ChartHistory):ChartHistory{
 if(!h.future.length)return h;
 return {past:[...h.past,h.present],present:h.future[0],future:h.future.slice(1)};
}
