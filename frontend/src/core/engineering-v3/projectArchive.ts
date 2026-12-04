import JSZip from 'jszip';
import {parseNativePathData} from '../engineering-canvas/nativePaths';
import type {EditDocument,EditSession} from './editing';
import type {Route,RegionResult} from './contracts';
export interface ProjectRegion {key:string;document:EditDocument}
export interface EngineeringProjectArchive {version:1;documentId:string;regions:ProjectRegion[]}
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x);
const point=(x:unknown)=>object(x)&&finite(x.x)&&finite(x.y);
const strings=(x:unknown)=>Array.isArray(x)&&x.every(v=>typeof v==='string');
function route(x:unknown):x is Route{
  if(!object(x)||typeof x.id!=='string'||!strings(x.sourceIds)||!object(x.curve)||!['centerline','paired-boundary','thick-stroke','filled-outline','raster-stroke'].includes(String(x.kind)))return false;
  const c=x.curve;
  if(c.kind==='line')return object(c.line)&&point(c.line.a)&&point(c.line.b);
  if(c.kind==='cubic')return object(c.cubic)&&['p0','p1','p2','p3'].every(k=>point((c.cubic as Record<string,unknown>)[k]));
  if(c.kind==='ellipse')return object(c.ellipse)&&point(c.ellipse.center)&&['rx','ry','rotation','start','sweep'].every(k=>finite((c.ellipse as Record<string,unknown>)[k]))&&Number(c.ellipse.rx)>0&&Number(c.ellipse.ry)>0;
  return false;
}
function result(x:unknown):x is RegionResult{
  if(!object(x)||!object(x.acquired)||!object(x.profile)||!Array.isArray(x.routes)||!x.routes.every(route)||!strings(x.remainingPathIds)||!strings(x.notes))return false;
  const a=x.acquired,i=a.input,p=x.profile;
  if(!object(i)||typeof i.documentId!=='string'||typeof i.revision!=='string'||!object(i.region)||typeof i.region.id!=='string'||!finite(i.region.pageNumber)||!object(i.region.rect))return false;
  const r=i.region.rect;
  return finite(r.x)&&finite(r.y)&&finite(r.width)&&finite(r.height)&&r.width>0&&r.height>0
    &&Array.isArray(a.paths)&&Array.isArray(a.text)&&Array.isArray(a.ocr)&&Array.isArray(a.raster)&&strings(a.notes)
    &&['plan','elevation','isometric','schematic'].includes(String(p.view))&&['centerline','pipe-od','thick-line','mixed'].includes(String(p.representation))
    &&['auto','native','raster','hybrid'].includes(String(p.source))&&['nts','scaled','dimension-driven','unknown'].includes(String(p.scale))
    &&['tolerancePt','minPairWidthPt','maxPairWidthPt','thickStrokePt'].every(k=>finite(p[k]));
}
export function regionStorageKey(base:RegionResult):string{
  const {revision,region}=base.acquired.input;return JSON.stringify([revision,region.id,region.rect]);
}
export function sessionDocument(doc:EditDocument):EditSession{return {present:doc,past:[],future:[]};}
export function makeArchive(documentId:string,regions:ReadonlyMap<string,EditSession>):EngineeringProjectArchive{
  return {version:1,documentId,regions:[...regions].map(([key,session])=>({key,document:session.present}))};
}
// JSON otherwise silently drops a user's explicit removal of a recognized length or attribute.
export function encodeArchive(archive:EngineeringProjectArchive):string{
  return JSON.stringify(archive,(_key,value)=>value===undefined?null:value);
}
function reviveDocument(x:unknown):EditDocument{
  if(!object(x)||!result(x.base)||!object(x.overlay)||!object(x.options)||!finite(x.serial))throw Error('Unreadable V3 region.');
  const o=x.overlay;
  if(!object(o.replacements)||!Object.values(o.replacements).every(route)||!strings(o.removed)||!object(o.attributes)||!object(o.lengths)||!object(o.componentKinds))throw Error('Unreadable V3 edits.');
  if(x.cadEdits!==undefined){
    if(!object(x.cadEdits))throw Error('Unreadable native CAD entities.');
    for(const [id,e] of Object.entries(x.cadEdits)){
      if(!object(e)||e.pathId!==id||!finite(e.pageNumber)||!finite(e.x)||!finite(e.y)||typeof e.hidden!=='boolean'||typeof e.pathSha256!=='string')throw Error('Unreadable native CAD entry.');
      if(e.native!==undefined)e.native=parseNativePathData(e.native);
    }
  }
  if(x.cadGroups!==undefined&&(!object(x.cadGroups)||!Object.values(x.cadGroups).every(strings)))throw Error('Unreadable CAD groups.');
  if(x.hiddenRoutes!==undefined&&!strings(x.hiddenRoutes))throw Error('Unreadable hidden routes.');
  return x as unknown as EditDocument;
}
/** Read our own archive schema; malformed regions can be skipped while usable regions are recovered. */
export function decodeArchive(text:string):{archive:EngineeringProjectArchive;notes:string[]}{
  // Drop prototype-mutating keys in portable files. Restore explicit null as undefined without deleting properties.
  const parsed:unknown=JSON.parse(text,(k,v)=>['__proto__','constructor','prototype'].includes(k)?undefined:v);
  const notes:string[]=[],regions:ProjectRegion[]=[];
  if(!object(parsed))throw Error('Unreadable V3 project.');
  const restore=(v:unknown):unknown=>{
    if(v===null)return undefined;
    if(Array.isArray(v))return v.map(restore);
    if(object(v))return Object.fromEntries(Object.entries(v).map(([k,q])=>[k,restore(q)]));
    return v;
  };
  if(parsed.version===1&&typeof parsed.documentId==='string'&&Array.isArray(parsed.regions)){
    for(const entry of parsed.regions){
      try{
        if(!object(entry))throw Error('Unreadable region.');
        const doc=reviveDocument(restore(entry.document));
        regions.push({key:regionStorageKey(doc.base),document:doc});
      }catch(e){notes.push(String(e));}
    }
    return {archive:{version:1,documentId:parsed.documentId,regions},notes};
  }
  // Earlier V3 JSON export contained only the active edit document.
  const doc=reviveDocument(restore(parsed));
  return {archive:{version:1,documentId:doc.base.acquired.input.documentId,regions:[{key:regionStorageKey(doc.base),document:doc}]},notes};
}
export async function exportProjectZip(archive:EngineeringProjectArchive):Promise<Blob>{
  const zip=new JSZip();zip.file('engineering-v3/project.json',encodeArchive(archive));
  return zip.generateAsync({type:'blob',compression:'DEFLATE'});
}
export async function importProjectFile(file:Blob):Promise<ReturnType<typeof decodeArchive>>{
  const header=new Uint8Array(await file.slice(0,4).arrayBuffer());
  if(header[0]===80&&header[1]===75){
    const zip=await JSZip.loadAsync(await file.arrayBuffer());
    const member=zip.file('engineering-v3/project.json');
    if(!member)throw Error('No Engineering V3 project in this ZIP.');
    return decodeArchive(await member.async('string'));
  }
  return decodeArchive(await file.text());
}
