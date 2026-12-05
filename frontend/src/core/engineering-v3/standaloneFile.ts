import JSZip from 'jszip';
import {makeStandaloneCad,parseStandaloneCad,type CadSheet,type StandaloneCadFile} from '../engineering-canvas/standaloneDocument';
import type {EditSession} from './editing';
import {
  decodeArchive,encodeArchive,makeArchive,regionStorageKey,sessionDocument,
  type EngineeringProjectArchive,type ProjectRegion,
} from './projectArchive';
import {standaloneV3Session} from './standalone';

export const STANDALONE_V3_SHEET_MEMBER='engineering-v3/standalone-sheet.json';
const PROJECT_MEMBER='engineering-v3/project.json';
const FORMAT='doc-hub-standalone-canvas';

export interface LoadedStandaloneCadFile {
  sheet:CadSheet;
  session:EditSession;
  source:'v2-json'|'v3';
  notes:string[];
}

function validateSheet(sheet:CadSheet):CadSheet {
  return makeStandaloneCad(sheet,[]).sheet;
}

function isStandaloneRegion(row:ProjectRegion,documentId:string):boolean {
  const {input}=row.document.base.acquired;
  const {rect}=input.region;
  return input.documentId===documentId&&input.revision===documentId
    &&input.region.id===`standalone-${documentId}`&&input.region.pageNumber===1&&rect.x===0&&rect.y===0;
}

function matchesDimensions(row:ProjectRegion,sheet:CadSheet):boolean {
  const {rect}=row.document.base.acquired.input.region;
  return rect.width===sheet.width&&rect.height===sheet.height;
}

/** Bind the validated drawing to a chosen active sheet without changing entities or physical options. */
export function bindStandaloneV3Session(sheet:CadSheet,session:EditSession):EditSession {
  const validated=validateSheet(sheet),doc=session.present;
  const {acquired}=doc.base,{input}=acquired;
  const row:ProjectRegion={key:regionStorageKey(doc.base),document:doc};
  if(!isStandaloneRegion(row,input.documentId)||!matchesDimensions(row,validated))
    throw new Error('The drawing does not match this Canvas sheet.');
  if(input.documentId===validated.id&&input.region.name===validated.title)return session;
  const region={...input.region,id:`standalone-${validated.id}`,name:validated.title};
  // Imported files carry the current document only, not another sheet's undo history.
  return sessionDocument({...doc,base:{...doc.base,acquired:{...acquired,input:{
    ...input,documentId:validated.id,revision:validated.id,region,
  }}}});
}

/** The normal standalone file contains only the exact active region and V3 edit document. */
export function buildStandaloneV3Archive(sheet:CadSheet,session:EditSession):EngineeringProjectArchive {
  const validated=validateSheet(sheet);
  if(session.present.base.acquired.input.documentId!==validated.id)
    throw new Error('The Canvas session does not belong to that sheet.');
  const bound=bindStandaloneV3Session(validated,session);
  return makeArchive(validated.id,new Map([[regionStorageKey(bound.present.base),bound]]));
}

export async function saveStandaloneV3File(sheet:CadSheet,session:EditSession):Promise<Blob> {
  const validated=validateSheet(sheet),archive=buildStandaloneV3Archive(validated,session);
  const zip=new JSZip();
  zip.file(PROJECT_MEMBER,encodeArchive(archive));
  zip.file(STANDALONE_V3_SHEET_MEMBER,JSON.stringify({format:FORMAT,version:1,sheet:validated}));
  return zip.generateAsync({type:'blob',compression:'DEFLATE'});
}

function readSheetMetadata(raw:unknown):CadSheet {
  if(!raw||typeof raw!=='object')throw new Error('Unreadable Canvas sheet metadata.');
  const value=raw as {format?:unknown;version?:unknown;sheet?:CadSheet};
  if(value.format!==FORMAT||value.version!==1||!value.sheet)
    throw new Error('Unsupported Canvas sheet metadata.');
  return validateSheet(value.sheet);
}

function loadV3(archive:EngineeringProjectArchive,notes:string[],metadata?:CadSheet,currentSheet?:CadSheet):LoadedStandaloneCadFile {
  const rows=archive.regions.filter(row=>isStandaloneRegion(row,archive.documentId));
  if(metadata){
    if(metadata.id!==archive.documentId||archive.regions.length!==1||rows.length!==1||!matchesDimensions(rows[0],metadata))
      throw new Error('The V3 drawing does not match its Canvas sheet metadata.');
    return {sheet:metadata,session:bindStandaloneV3Session(metadata,sessionDocument(rows[0].document)),source:'v3',notes};
  }
  const current=currentSheet&&validateSheet(currentSheet);
  if(!current)throw new Error('This older V3 drawing has no sheet settings. Open it from a Canvas sheet of the same size.');
  const matches=rows.filter(row=>matchesDimensions(row,current));
  if(matches.length!==1)throw new Error('This older V3 drawing does not contain a unique region matching the current Canvas sheet.');
  return {sheet:current,session:bindStandaloneV3Session(current,sessionDocument(matches[0].document)),source:'v3',notes:[
    ...notes,'Older V3 drawing: retained the current Canvas sheet settings.',
  ]};
}

/** Read without replacing the current UI document. The caller owns replacement and save prompts. */
export async function loadStandaloneCadFile(file:Blob,currentSheet?:CadSheet):Promise<LoadedStandaloneCadFile> {
  const header=new Uint8Array(await file.slice(0,4).arrayBuffer());
  if(header[0]===0x50&&header[1]===0x4b){
    const zip=await JSZip.loadAsync(await file.arrayBuffer());
    const project=zip.file(PROJECT_MEMBER),metadataFile=zip.file(STANDALONE_V3_SHEET_MEMBER);
    if(!project)throw new Error('No standalone Canvas drawing in this ZIP.');
    const {archive,notes}=decodeArchive(await project.async('string'));
    const metadata=metadataFile?readSheetMetadata(JSON.parse(await metadataFile.async('string'))):undefined;
    return loadV3(archive,notes,metadata,currentSheet);
  }
  const text=await file.text(),parsed:unknown=JSON.parse(text);
  if(parsed&&typeof parsed==='object'&&'format' in parsed&&parsed.format==='pdfhub-cad'){
    const legacy=parseStandaloneCad(parsed);
    return {sheet:legacy.sheet,session:standaloneV3Session(legacy.sheet,legacy.entities),source:'v2-json',notes:[]};
  }
  const {archive,notes}=decodeArchive(text);
  return loadV3(archive,notes,undefined,currentSheet);
}

/** Explicit compatibility output: preserves authored native CAD only, not V3 engineering routes/metadata. */
export function exportStandaloneLegacyNativeFile(sheet:CadSheet,session:EditSession):StandaloneCadFile {
  const archive=buildStandaloneV3Archive(sheet,session);
  const entities=Object.values(archive.regions[0].document.cadEdits??{}).filter(edit=>edit.native!==undefined);
  return makeStandaloneCad(sheet,entities);
}
