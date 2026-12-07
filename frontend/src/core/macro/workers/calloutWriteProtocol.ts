import type {PdfEditAdapter} from '@/adapters/pdf-edit/PdfEditAdapter';
export type CalloutOps=Parameters<typeof PdfEditAdapter.drawProfessionalCallouts>[1];
export type CalloutWriteRequest={id:number;source?:Uint8Array;sourceId:number;ops:CalloutOps;serialization:'full'|'incremental'};
export type CalloutWriteResponse={id:number;bytes:Uint8Array;append:boolean}|{id:number;error:string};
export function exactPrefix(source:Uint8Array,result:Uint8Array):boolean{
  if(result.length<source.length)return false;
  for(let i=0;i<source.length;i++)if(source[i]!==result[i])return false;
  return true;
}
