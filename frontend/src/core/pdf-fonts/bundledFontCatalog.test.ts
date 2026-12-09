// @vitest-environment node
import { describe,it,expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { BUNDLED_PDF_FAMILIES,bundledRecoveryCandidates,bundledFontStyle } from './bundledFontCatalog';
import { parseImportedFont,fontHasUsableCharacter } from './localFontLibrary';
import { loadArchivalFontAsset,type ArchivalFontAssetKey } from '../pdfa/assets/archivalFontBundle';
import manifest from './assets/expanded/manifest.json';
const sample:Record<string,string>={
  IBMPlexSans:'AéΩ',IBMPlexSerif:'AéΩ',IBMPlexMono:'Aé',LiberationSans:'AéΩ',
  Carlito:'AéΩ',Caladea:'Aé',NotoSans:'AéΩ',NotoSerif:'AéΩ',
  NotoSansTamil:'தமிழ்',NotoSansDevanagari:'हिन्दी',NotoSansArabic:'عربي',
  NotoSansBengali:'বাংলা',NotoSansMath:'⨌⨂⟂',NotoSansSymbols2:'⎔🞄',
};
function gitBlobHash(bytes:Uint8Array){
  return createHash('sha1').update('blob '+bytes.byteLength+'\0').update(bytes).digest('hex');
}
describe('actual bundled PDF font inventory',()=>{
  for(const family of BUNDLED_PDF_FAMILIES)for(const style of family.styles){
    const name=family.id+'-'+style;
    it(name+' is a real licensed static font with declared coverage',async()=>{
      const bytes=family.origin==='archival'?loadArchivalFontAsset(('sans'+style) as ArchivalFontAssetKey):
        await readFile(new URL('./assets/'+(family.origin==='plex'?'ibm-plex':'expanded')+'/'+name+'.ttf',import.meta.url));
      const {outline,info}=await parseImportedFont(bytes);
      expect(info.format).toBe('TTF');
      expect(outline.postscriptName).toBeTruthy();
      // Full face metadata can use hyphens or omit "Regular".
      const normalize=(name:string)=>name.replace(/[\s-]/g,'').toLowerCase();
      const familyName=normalize(outline.familyName!);
      const familyId=normalize(family.id);
      // Noto Serif uses legacy Windows style-specific family names while
      // typographic name records retain the shared family. Its PostScript
      // name identifies the physical style even if subfamily is "Regular".
      expect([familyId,familyId+normalize(style)]).toContain(familyName);
      const styleName=normalize(outline.postscriptName!+' '+outline.subfamilyName!);
      expect(styleName.includes('bold')).toBe(style.includes('Bold'));
      expect(styleName.includes('italic')||styleName.includes('oblique')).toBe(style.includes('Italic'));
      if(family.id==='IBMPlexMono')expect(outline.hasGlyphForCodePoint('Ω'.codePointAt(0)!)).toBe(false);
      for(const c of Array.from(sample[family.id])){
        expect(outline.hasGlyphForCodePoint(c.codePointAt(0)!)).toBe(true);
        // Complex combining marks must be shaped later. Check coverage,
        // not an independent glyph advance that would misrepresent them.
        if(family.nativeRecovery)expect(fontHasUsableCharacter(outline,c)).toBe(true);
      }
      if(family.origin==='expanded'){
        const record=manifest.assets.find(a=>a.file===name+'.ttf');
        expect(record).toBeDefined();
        expect(gitBlobHash(bytes)).toBe(record!.gitBlobSha1);
        const license=await readFile(new URL('../../../public/licenses/'+record!.license,import.meta.url),'utf8');
        expect(license).toContain('SIL OPEN FONT LICENSE');
      }
    });
  }
  it('accounts for each pinned face once without phantom families or duplicate provenance',()=>{
    const names=BUNDLED_PDF_FAMILIES.flatMap(f=>f.origin==='expanded'?f.styles.map(s=>f.id+'-'+s+'.ttf'):[]);
    expect(names.sort()).toEqual(manifest.assets.map(a=>a.file).sort());
    expect(new Set(names).size).toBe(26);
    expect(BUNDLED_PDF_FAMILIES).toHaveLength(14);
  });
  it('selects source-compatible actual styles and permits user preference',()=>{
    expect(bundledRecoveryCandidates('Calibri-Bold','sans','Bold')[0].family.id).toBe('Carlito');
    expect(bundledRecoveryCandidates('Cambria-Italic','serif','Italic')[0].family.id).toBe('Caladea');
    expect(bundledRecoveryCandidates('ArialMT','sans','Regular')[0].family.id).toBe('LiberationSans');
    expect(bundledRecoveryCandidates('Helvetica','sans','Regular','NotoSansMath')[0].family.id).toBe('NotoSansMath');
    expect(bundledRecoveryCandidates('Cambria','serif','BoldItalic','NotoSansTamil').some(c=>c.family.id==='NotoSansTamil')).toBe(false);
    expect(bundledRecoveryCandidates('Helvetica','sans','Bold').filter(c=>c.family.category==='symbols').every(c=>c.style==='Regular')).toBe(true);
    expect(bundledFontStyle(true,true)).toBe('BoldItalic');
  });
  it('detects five deliberately invalid asset/metadata/coverage conditions',async()=>{
    const bytes=await readFile(new URL('./assets/expanded/NotoSansMath-Regular.ttf',import.meta.url));
    const record=manifest.assets.find(a=>a.file==='NotoSansMath-Regular.ttf')!;
    const tampered=Uint8Array.from(bytes);tampered[tampered.length-1]^=1;
    expect(gitBlobHash(tampered)).not.toBe(record.gitBlobSha1);
    const {outline}=await parseImportedFont(bytes);
    expect(fontHasUsableCharacter(outline,'漢')).toBe(false);
    expect(outline.familyName).not.toBe('Calibri');
    expect(manifest.assets.some(a=>a.file==='NotoSansMath-Bold.ttf')).toBe(false);
    expect(new Set([...manifest.assets,record].map(a=>a.file)).size).toBeLessThan(manifest.assets.length+1);
  });
});
