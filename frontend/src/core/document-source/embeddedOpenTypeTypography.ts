import type {NativeFontTypography} from './nativeStandard14Typography';

/** Read original family/style from the sanitized embedded SFNT, not PDF resource
 * aliases. All offsets are checked; no font registration, decoding or embedding. */
export function embeddedOpenTypeTypography(bytes: unknown): NativeFontTypography|undefined {
 if(!(bytes instanceof Uint8Array)||bytes.byteLength<12)return;
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const signature=view.getUint32(0);
 if(signature!==0x00010000&&signature!==0x4f54544f&&signature!==0x74727565)return;
 const count=view.getUint16(4);
 if(!count||12+16*count>view.byteLength)return;
 const table=(tag:number)=>{
  for(let i=0;i<count;i++){
   const p=12+i*16;
   if(view.getUint32(p)!==tag)continue;
   const offset=view.getUint32(p+8),length=view.getUint32(p+12);
   if(offset>view.byteLength||length>view.byteLength-offset)return;
   return {offset,length};
  }
 };
 const names=table(0x6e616d65);
 if(!names||names.length<6)return;
 const start=names.offset,n=view.getUint16(start+2),storage=view.getUint16(start+4);
 if(view.getUint16(start)>1||6+12*n>names.length||storage<6+12*n||storage>names.length)return;
 const records=new Map<number,{text:string;score:number}>();
 for(let i=0;i<n;i++){
  const p=start+6+i*12,platform=view.getUint16(p),encoding=view.getUint16(p+2),language=view.getUint16(p+4);
  const id=view.getUint16(p+6),length=view.getUint16(p+8),offset=view.getUint16(p+10);
  if(![1,2,16,17].includes(id)||!length||length>512||offset>names.length-storage||length>names.length-storage-offset)continue;
  const at=start+storage+offset;
  let text='',score=0;
  if(platform===0||platform===3&&[0,1,10].includes(encoding)){
   if(length%2)continue;
   for(let k=0;k<length;k+=2)text+=String.fromCharCode(view.getUint16(at+k));
   score=platform===3&&language===0x409?4:3;
  }else if(platform===1&&encoding===0){
   const raw=bytes.subarray(at,at+length);
   if(raw.some(c=>c<32||c>126))continue;
   text=String.fromCharCode(...raw);score=language===0?2:1;
  }else continue;
  text=text.trim();
  if(!text||Array.from(text).some(ch=>{const code=ch.charCodeAt(0);return code<32||code===127;}))continue;
  const old=records.get(id);
  if(!old||score>old.score)records.set(id,{text,score});
 }
 const family=(records.get(16)?.text??records.get(1)?.text)?.replace(/^[A-Z]{6}\+/u,'');
 if(!family||!/^[-\p{L}\p{N} ._]{1,100}$/u.test(family)||/^(?:CIDFont|UnknownFont|g_d\d+_f\d+|F\d+$)/i.test(family))return;
 const style=records.get(17)?.text??records.get(2)?.text;
 const os=table(0x4f532f32),head=table(0x68656164);
 const selection=os&&os.length>=64?view.getUint16(os.offset+62):undefined;
 const mac=head&&head.length>=46?view.getUint16(head.offset+44):undefined;
 const bold=style!==undefined&&/bold|black|heavy/i.test(style)||!!(selection!==undefined?selection&32:mac!==undefined?mac&1:0);
 const italic=style!==undefined&&/italic|oblique/i.test(style)||!!(selection!==undefined?selection&513:mac!==undefined?mac&2:0);
 if(style===undefined&&selection===undefined&&mac===undefined)return {fontFamily:family};
 return {fontFamily:family,bold,italic};
}
