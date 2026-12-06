type Lib=typeof import('pdf-lib');
type Dict=import('pdf-lib').PDFDict;
type Doc=import('pdf-lib').PDFDocument;
type Obj=import('pdf-lib').PDFObject;

function usableForm(value:Obj|undefined,lib:Lib):boolean{
  if(!(value instanceof lib.PDFStream))return false;
  const array=(key:string)=>{const entry=value.dict.context.lookup(value.dict.get(lib.PDFName.of(key)));
    if(!(entry instanceof lib.PDFArray))return undefined;
    const result=entry.asArray().map(item=>{const n=value.dict.context.lookup(item);return n instanceof lib.PDFNumber?n.asNumber():NaN;});
    return result.every(Number.isFinite)?result:undefined;};
  const bbox=array('BBox');
  const matrix=array('Matrix')??(value.dict.has(lib.PDFName.of('Matrix'))?[]:[1,0,0,1,0,0]);
  return Boolean(bbox?.length===4&&bbox[2]>bbox[0]&&bbox[3]>bbox[1]&&matrix.length===6
    &&Math.abs(matrix[0]*matrix[3]-matrix[1]*matrix[2])>1e-12);
}
/** AP normal, rollover and down values may be Form streams or named-state
 * dictionaries. Preserve the entire state family, not just its current N. */
export function supportsNativeAppearanceStates(doc:Doc,appearance:Obj|undefined,lib:Lib):boolean{
  const ap=doc.context.lookup(appearance);
  if(!(ap instanceof lib.PDFDict)||!ap.has(lib.PDFName.of('N')))return false;
  return ap.entries().every(([key,raw])=>{
    if(!['N','R','D'].includes(key.decodeText()))return false;
    const value=doc.context.lookup(raw);
    if(value instanceof lib.PDFStream)return usableForm(value,lib);
    return value instanceof lib.PDFDict&&value.keys().length>0&&value.entries().every(([,state])=>usableForm(doc.context.lookup(state),lib));
  });
}
export function mapNativeAppearanceStates(doc:Doc,appearance:Obj,lib:Lib,map:(source:Obj)=>Obj):Dict{
  if(!supportsNativeAppearanceStates(doc,appearance,lib))throw new Error('Unsupported native appearance state geometry.');
  const ap=doc.context.lookup(appearance,lib.PDFDict);
  const target=doc.context.obj({}) as Dict;
  for(const [key,raw] of ap.entries()){
    const value=doc.context.lookup(raw);
    if(value instanceof lib.PDFStream)target.set(key,map(raw));
    else{
      const states=doc.context.obj({}) as Dict;
      for(const [state,form] of (value as Dict).entries())states.set(state,map(form));
      target.set(key,states);
    }
  }
  return target;
}
