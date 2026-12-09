/** Shared physical byte planning. All ranges refer to the original decoded stream. */
export interface NativeBytePatch { start: number; end: number; bytes: Uint8Array }
export interface NativeBytePatchPlan { bytes: Uint8Array; ranges: readonly {sourceStart:number;sourceEnd:number;outputStart:number;outputEnd:number}[] }
export function sameDecodedBytes(a: Uint8Array,b: Uint8Array): boolean {
  return a.length === b.length && a.every((v,i)=>v===b[i]);
}
/** No mutation, no source guessing: the caller supplies actual decoded live and inspected bytes. */
export function planNativeBytePatches(live: Uint8Array, inspected: Uint8Array, patches: readonly NativeBytePatch[]): NativeBytePatchPlan {
  if (!sameDecodedBytes(live,inspected)) throw Error('The physical source stream changed before editing.');
  const sorted=[...patches].sort((a,b)=>a.start-b.start||a.end-b.end);
  let size=live.length, end=0, priorStart=-1;
  for(const p of sorted){
    if(!Number.isSafeInteger(p.start)||!Number.isSafeInteger(p.end)||p.start<0||p.end<p.start||p.end>live.length)
      throw Error('A physical patch is outside its decoded stream.');
    if(p.start<end||p.start===priorStart) throw Error('Physical patches overlap or have an ambiguous shared anchor.');
    end=p.end;priorStart=p.start;size+=p.bytes.length-(p.end-p.start);
    if(!Number.isSafeInteger(size)||size<0)throw Error('Invalid rewritten stream length.');
  }
  const out=new Uint8Array(size), ranges:NativeBytePatchPlan['ranges'][number][]=[];
  let source=0,target=0;
  for(const p of sorted){
    const gap=live.subarray(source,p.start);out.set(gap,target);target+=gap.length;
    const outputStart=target;out.set(p.bytes,target);target+=p.bytes.length;
    ranges.push({sourceStart:p.start,sourceEnd:p.end,outputStart,outputEnd:target});source=p.end;
  }
  out.set(live.subarray(source),target);
  return {bytes:out,ranges};
}
