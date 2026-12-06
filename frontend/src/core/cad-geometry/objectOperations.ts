/** Prepare independent changes before publishing one undoable operation.
 * A failed target retains its original object. Publication and ownership
 * checks remain the responsibility of the existing document transaction. */
export function prepareIndependentObjectChanges<T, R>(
  objects: readonly T[], id: (object:T)=>string, prepare:(object:T)=>R|undefined,
): {changes:R[]; warnings:string[]} {
  const changes:R[]=[],warnings:string[]=[];
  for(const object of objects){
    try {
      const change=prepare(object);
      if(change!==undefined)changes.push(change);
    } catch(cause) {
      warnings.push(id(object)+': '+(cause instanceof Error?cause.message:String(cause)));
    }
  }
  return {changes,warnings};
}

export function summarizeObjectWarnings(warnings:readonly string[]):string{
  if(!warnings.length)return '';
  return ' '+warnings.length+' object(s) unchanged: '+warnings.slice(0,3).join('; ')+(warnings.length>3?'…':'');
}
