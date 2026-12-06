import type {AppearanceSnapshot,AppearanceField} from './contracts';
/** Shared property equality. Normalize hex spelling, but never coerce
 * strings to numeric properties or compare unrelated content fields. */
export function equalAppearanceValue(a:unknown,b:unknown):boolean{
  const hex=(v:unknown)=>typeof v==='string'&&/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(v);
  const canonical=(v:string)=>v.length===4?'#'+v.slice(1).split('').map(c=>c+c).join('').toLowerCase():v.toLowerCase();
  if(typeof a==='string'&&typeof b==='string'&&hex(a)&&hex(b))return canonical(a)===canonical(b);
  return Object.is(a,b);
}
export function matchesAppearanceFields(source:AppearanceSnapshot,target:AppearanceSnapshot,fields:readonly AppearanceField[],sameType:boolean):boolean{
  if(sameType&&source.type!==target.type)return false;
  if(!fields.length)return sameType;
  return fields.every(f=>source.properties[f]!==undefined&&target.properties[f]!==undefined&&equalAppearanceValue(source.properties[f],target.properties[f]));
}
