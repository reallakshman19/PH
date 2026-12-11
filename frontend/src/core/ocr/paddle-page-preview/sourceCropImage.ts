/** Review the actual rendered PNG passed to the recognizer, without a second
 * rasterization. No source text, OCR result or correction is modified. */
export function sourceCropImage(bytes:Uint8Array):string|undefined{
 if(bytes.length<24||![137,80,78,71,13,10,26,10].every((n,i)=>bytes[i]===n))return;
 try{
  const chunks:string[]=[];
  for(let i=0;i<bytes.length;i+=8192)chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
  return 'data:image/png;base64,'+btoa(chunks.join(''));
 }catch{return undefined;}
}
