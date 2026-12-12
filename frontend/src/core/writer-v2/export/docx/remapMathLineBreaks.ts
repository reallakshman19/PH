import type {SourceMathProjection} from '../../../document-source/nativeMathProjection';
/** Change physical wrapping only outside witnessed mathematical spans.
 * All nonwhitespace tokens and span literals must agree exactly. */
export function remapMathLineBreaks(projection:SourceMathProjection,before:string,after:string):SourceMathProjection|undefined{
 if(projection.text!==before)return;
 const old=[...before.matchAll(/\S+/gu)],next=[...after.matchAll(/\S+/gu)];
 if(old.length!==next.length||old.some((m,i)=>m[0]!==next[i][0]))return;
 const map=(offset:number)=>{const i=old.findIndex(m=>offset>=m.index!&&offset<m.index!+m[0].length);return i<0?undefined:next[i].index!+offset-old[i].index!;};
 const spans:SourceMathProjection['spans']=[];let previous=0;
 for(const s of projection.spans){
  if(!Number.isSafeInteger(s.start)||!Number.isSafeInteger(s.end)||s.start<previous||s.end<=s.start||s.end>before.length)return;
  const start=map(s.start),last=map(s.end-1);if(start===undefined||last===undefined||after.slice(start,last+1)!==before.slice(s.start,s.end))return;
  spans.push({...s,start,end:last+1});previous=s.end;
 }
 return {...projection,text:after,spans};
}
