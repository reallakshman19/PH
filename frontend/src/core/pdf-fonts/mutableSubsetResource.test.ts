// @vitest-environment node
import * as lib from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { parseImportedFont } from './localFontLibrary';
import { editorFontFeatures } from './bundledFontCatalog';
import { getMutableSubsetResource } from './mutableSubsetResource';
import { refreshGeneratedPdfContentStreams } from '../pdf/refreshGeneratedPdfContentStreams';

const styles=['Regular','Bold','Italic','BoldItalic'] as const;
const characters=Array.from('Zs4éøΩβ−€ÅΔЖ±£µçñüäöØæœß§');
const files=import.meta.glob<string>('./assets/ibm-plex/IBMPlexSans-*.ttf',{eager:true,query:'?inline',import:'default'});

function streamBytes(doc:lib.PDFDocument,index:number) {
  const page=doc.getPage(index), contents=page.node.lookup(lib.PDFName.of('Contents'));
  const streams=contents instanceof lib.PDFArray?contents.asArray():[page.node.get(lib.PDFName.of('Contents'))!];
  return streams.map(ref=>{
    const stream=doc.context.lookup(ref);
    if(!(stream instanceof lib.PDFRawStream))throw Error('Expected serialized page stream');
    return Array.from(lib.decodePDFRawStream(stream).decode());
  });
}

describe('retained PDF subset resource lifecycle',()=>{
  for(const style of styles)it('publishes 25 successive '+style+' glyphs without modifying the old font resources',async()=>{
    const bytes=lib.decodeFromBase64DataUri(files['./assets/ibm-plex/IBMPlexSans-'+style+'.ttf']);
    const {kit}=await parseImportedFont(bytes);
    const doc=await lib.PDFDocument.create();
    doc.registerFontkit(kit);
    const page=doc.addPage([612,792]),control=doc.addPage([612,792]);
    control.drawText('UNAFFECTED CONTROL',{font:await doc.embedFont(lib.StandardFonts.Helvetica),size:12,x:72,y:700});
    refreshGeneratedPdfContentStreams(doc,lib);
    let saved=await doc.save({objectsPerTick:1000});
    const before=streamBytes(await lib.PDFDocument.load(saved),1);
    const cache=new Map<string,Promise<lib.PDFFont>>();
    const create=()=>doc.embedFont(bytes,{subset:true,features:editorFontFeatures});
    const acquire=()=>getMutableSubsetResource(doc,cache,style,create,font=>font);
    const prior=new Map<string,string>();
    for(const [i,c] of characters.entries()){
      const [font,same]=await Promise.all([acquire(),acquire()]);
      expect(same).toBe(font);
      expect(prior.has(font.ref.toString())).toBe(false);
      page.drawText(c,{font,size:12,x:72,y:750-i*27});
      refreshGeneratedPdfContentStreams(doc,lib);
      saved=await doc.save({objectsPerTick:1000});
      for(const [ref,dict] of prior){
        const entry=doc.context.enumerateIndirectObjects().find(([key])=>key.toString()===ref);
        expect(entry?.[1].toString()).toBe(dict);
      }
      const dict=doc.context.lookup(font.ref);
      expect(dict).toBeInstanceOf(lib.PDFDict);
      prior.set(font.ref.toString(),dict!.toString());
    }
    expect(prior.size).toBe(25);
    expect(streamBytes(await lib.PDFDocument.load(saved),1)).toEqual(before);
    // Keep the exact Unicode assertion; PDF.js defaults to compatibility normalization.
    const reopened=await getDocument({data:saved.slice()}).promise;
    try{
      const items=(await (await reopened.getPage(1)).getTextContent({disableNormalization:true})).items;
      for(const [i,c] of characters.entries()){
        const row=items.filter(item=>'str' in item&&Math.abs(item.transform[5]-(750-i*27))<.01);
        expect(row.map(item=>'str' in item?item.str:'').join('')).toBe(c);
      }
    }finally{await reopened.destroy();}
  },60000);
});
