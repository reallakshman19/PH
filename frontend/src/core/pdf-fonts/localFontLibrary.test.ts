// @vitest-environment node
import { describe, expect, it, beforeAll } from 'vitest';
import { inspectFontContainer, parseImportedFont, fontHasUsableCharacter } from './localFontLibrary';
import { pdfLib } from '../pdf/lazyPdfLib';
const names=['Regular','Bold','Italic','BoldItalic'] as const;
const bytes=new Map<string,Uint8Array>();
beforeAll(async()=>{
  const lib=await pdfLib();
  const files=import.meta.glob<string>('./assets/ibm-plex/IBMPlexSans-*.ttf',{eager:true,query:'?inline',import:'default'});
  for(const name of names)bytes.set(name,lib.decodeFromBase64DataUri(files['./assets/ibm-plex/IBMPlexSans-'+name+'.ttf']));
});
function withFlags(source:Uint8Array,flags:number){
  const result=source.slice(),view=new DataView(result.buffer);
  for(let i=0;i<view.getUint16(4);i++){
    const offset=12+i*16;
    if(view.getUint32(offset)===0x4f532f32){
      view.setUint16(view.getUint32(offset+8)+8,flags);
      return result;
    }
  }
  throw Error('OS/2 missing from fixture');
}
describe('local font files and embedding permissions',()=>{
  for(const name of names)it('reads actual '+name+' face and verifies outline coverage',async()=>{
    const {info,outline}=await parseImportedFont(bytes.get(name)!);
    expect(info.format).toBe('TTF');
    expect(outline.familyName).toBe('IBM Plex Sans');
    expect(outline.postscriptName).toMatch(/^IBMPlexSans/);
    for(const char of Array.from('Zs4éøΩβ−€Å'))expect(fontHasUsableCharacter(outline,char)).toBe(true);
    expect(fontHasUsableCharacter(outline,'🦄')).toBe(false);
  });
  for(const flag of [2,4,512])it('does not admit forbidden editable embedding flags '+flag,()=>{
    expect(()=>inspectFontContainer(withFlags(bytes.get('Regular')!,flag))).toThrow(/editable outline embedding/);
  });
  it('preserves a no-subsetting permission rather than silently subsetting',()=>{
    expect(inspectFontContainer(withFlags(bytes.get('Regular')!,256))).toMatchObject({subset:false});
  });
  it('rejects a truncated physical font, regardless of its filename',()=>{
    expect(()=>inspectFontContainer(bytes.get('Regular')!.slice(0,100))).toThrow();
  });
  it('rejects invalid table offsets',()=>{
    const invalid=bytes.get('Regular')!.slice();
    new DataView(invalid.buffer).setUint32(20,0xffffffff);
    expect(()=>inspectFontContainer(invalid)).toThrow(/table range/);
  });
});
