import { openDB, type DBSchema } from 'idb';
import type { Font } from '@pdf-lib/fontkit';
import { loadArchivalFontkit } from '../pdfa/lazyFontkit';

export interface ImportedFontRecord {
  id: string;
  fileName: string;
  family: string;
  face: string;
  style: string;
  format: 'TTF' | 'OTF';
  embeddingFlags: number;
  bytes: Uint8Array;
}

interface FontDatabase extends DBSchema {
  fonts: {key: string; value: ImportedFontRecord};
  settings: {key: 'preferredBundledFont'; value: string};
}
let db: ReturnType<typeof openDB<FontDatabase>> | undefined;
function database() {
  if (!db) db = openDB<FontDatabase>('docplane-local-fonts', 2, {
    upgrade(database) {
      if(!database.objectStoreNames.contains('fonts'))database.createObjectStore('fonts', {keyPath:'id'});
      if(!database.objectStoreNames.contains('settings'))database.createObjectStore('settings');
    },
    blocking() { void db?.then(connection => connection.close()); db = undefined; },
  }).catch(error => { db = undefined; throw error; });
  return db;
}

/** Read actual SFNT directory and OS/2 embedding permission. No filename
 * based trust, no remote retrieval, no inferred permission from family. */
export function inspectFontContainer(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12) throw Error('Invalid font header.');
  const signature = view.getUint32(0);
  const format = signature === 0x00010000 ? 'TTF' : signature === 0x4f54544f ? 'OTF' : undefined;
  if (!format) throw Error('Choose a single-face TrueType or OpenType font file.');
  const count = view.getUint16(4);
  if (!count || 12+16*count > bytes.length) throw Error('Invalid font table directory.');
  const tables = new Map<number,{offset:number; length:number}>();
  for (let i=0;i<count;i++) {
    const at=12+i*16, tag=view.getUint32(at), offset=view.getUint32(at+8), length=view.getUint32(at+12);
    if (offset>bytes.length || length>bytes.length-offset || tables.has(tag)) throw Error('Invalid font table range.');
    tables.set(tag,{offset,length});
  }
  const os2=tables.get(0x4f532f32);
  if (!os2 || os2.length<10) throw Error('Font does not declare OS/2 embedding permissions.');
  const embeddingFlags=view.getUint16(os2.offset+8);
  // Restricted, preview/print-only and bitmap-only are not editable outlines.
  // No-subsetting is allowed by embedding the full font instead.
  if (embeddingFlags & (0x0002|0x0004|0x0200))
    throw Error('This font does not permit editable outline embedding.');
  if (tables.has(0x66766172)) throw Error('Use a static font face rather than a variable font file.');
  return {format,embeddingFlags,subset:!(embeddingFlags & 0x0100)} as const;
}

export async function parseImportedFont(bytes: Uint8Array) {
  const info=inspectFontContainer(bytes);
  const kit=await loadArchivalFontkit();
  const outline=kit.create(bytes);
  const face=outline.postscriptName, family=outline.familyName, style=outline.subfamilyName;
  if (!face || !family || !style ||
      !Number.isFinite(outline.unitsPerEm) || outline.unitsPerEm<=0)
    throw Error('Font face metadata is incomplete.');
  return {info,kit,outline,face,family,style};
}

export async function importLocalFont(fileName:string, bytes:Uint8Array, permissionConfirmed:boolean) {
  if (!permissionConfirmed) throw Error('Confirm permission to embed this font in editable PDFs.');
  const {info,face,family,style}=await parseImportedFont(bytes);
  const digest=await crypto.subtle.digest('SHA-256',Uint8Array.from(bytes));
  const id=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  const record:ImportedFontRecord={id,fileName,family,face,
    style,format:info.format,embeddingFlags:info.embeddingFlags,bytes:Uint8Array.from(bytes)};
  await (await database()).put('fonts',record);
  return record;
}

export async function listLocalFonts():Promise<ImportedFontRecord[]> {
  if (typeof indexedDB==='undefined') return [];
  return (await database()).getAll('fonts');
}

export async function removeLocalFont(id:string) {
  await (await database()).delete('fonts',id);
}

export function fontHasUsableCharacter(outline:Font,text:string) {
  if (Array.from(text).length!==1 || !outline.hasGlyphForCodePoint(text.codePointAt(0)!)) return false;
  const glyph=outline.glyphForCodePoint(text.codePointAt(0)!);
  if (glyph.id===0) return false;
  const path=glyph.path.toSVG(), box=glyph.bbox;
  return /^\p{Zs}$/u.test(text) ? !path.trim() && glyph.advanceWidth>0 :
    !!path.trim() && [box.minX,box.minY,box.maxX,box.maxY].every(Number.isFinite) &&
    box.maxX>box.minX && box.maxY>box.minY;
}

export async function getPreferredBundledFont():Promise<string|undefined> {
  if(typeof indexedDB==='undefined')return;
  try{return await (await database()).get('settings','preferredBundledFont');}
  catch{return undefined;} // Original-family automatic resolution remains available.
}

export async function setPreferredBundledFont(family:string|undefined) {
  const connection=await database();
  if(family)await connection.put('settings',family,'preferredBundledFont');
  else await connection.delete('settings','preferredBundledFont');
}

/** Match a user-imported face by exact family or PostScript identity and
 * explicit physical style. Ambiguous imports and unknown styles are not
 * silently chosen. This selects a record; its bytes are revalidated on use. */
export function matchingLocalMeasurementFont(records:readonly ImportedFontRecord[],name:string,style:'Regular'|'Bold'|'Italic'|'BoldItalic'):ImportedFontRecord|undefined {
  const identity=(s:string)=>s.trim().toLowerCase();
  const subfamily=(s:string)=>identity(s).replace(/[ -]/g,'');
  const requested=identity(name);
  if(!requested)return;
  const matches=records.filter(r=>(identity(r.family)===requested||identity(r.face)===requested)&&subfamily(r.style)===subfamily(style));
  return matches.length===1?matches[0]:undefined;
}
