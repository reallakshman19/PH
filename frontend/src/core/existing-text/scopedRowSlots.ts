/** Logical row offsets are not all PDF glyphs: whitespace between shows
 * can be inferred from position. Plan compatible replacement slots before
 * touching any source stream. Unchanged slots are omitted. */
export function planScopedRowSlots(text: string, ranges: readonly {start:number;end:number}[], replacement?: string) {
  if (!ranges.length || (replacement!==undefined && replacement.length!==text.length))
    throw Error('Use frame reflow for a change that does not preserve the original text slots.');
  const slots: { index:number; text:string; replacement?:string }[]=[];
  let end=0;
  for(const [index,range] of ranges.entries()){
    if(!Number.isSafeInteger(range.start)||!Number.isSafeInteger(range.end)||range.start<end||
       range.end<=range.start||range.end>text.length) throw Error('The selected Form row has invalid physical slot ranges.');
    if(replacement!==undefined && replacement.slice(end,range.start)!==text.slice(end,range.start))
      throw Error('Position-inferred spaces are not physical glyphs.');
    const source=text.slice(range.start,range.end),next=replacement?.slice(range.start,range.end);
    if(next===undefined||next!==source)slots.push({index,text:source,...(next!==undefined?{replacement:next}:{})});
    end=range.end;
  }
  if(replacement!==undefined && replacement.slice(end)!==text.slice(end))
    throw Error('Position-inferred spaces are not physical glyphs.');
  return slots;
}
