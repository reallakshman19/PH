import JSZip from 'jszip';
import {parseNativePathData} from '../engineering-canvas/nativePaths';
import {sanitizeRegionRecognition} from '../engineering-workspace/sourceRegions';
import type {EditDocument,EditSession} from './editing';
import type {AcquiredRegion,RegionInput,RegionResult,Route} from './contracts';
import type {CadHarvestedPath,CadTextAnchor} from '../cad-geometry/types';
import type {CadContent} from '../engineering-canvas/cadContent';
export interface ProjectRegion {key:string;document:EditDocument}
export interface EngineeringProjectArchive {version:1;documentId:string;regions:ProjectRegion[]}
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x);
const point=(x:unknown)=>object(x)&&finite(x.x)&&finite(x.y);
const strings=(x:unknown)=>Array.isArray(x)&&x.every(v=>typeof v==='string');
function route(x:unknown):x is Route{
  if(!object(x)||typeof x.id!=='string'||!strings(x.sourceIds)||!object(x.curve)||!['centerline','paired-boundary','thick-stroke','filled-outline','raster-stroke'].includes(String(x.kind)))return false;
  if(x.acquisitionSource!==undefined&&x.acquisitionSource!==null&&!['native','raster','authored','mixed'].includes(String(x.acquisitionSource)))return false;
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
    &&['plan','elevation','isometric','schematic','section','assembly-section'].includes(String(p.view))&&['centerline','pipe-od','thick-line','mixed'].includes(String(p.representation))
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
interface SharedSourceBucket{
  paths:Record<string,CadHarvestedPath>;
  texts:Record<string,CadTextAnchor>;
  ocr:Record<string,CadContent>;
}
const sourceBucketKey=({documentId,revision,region}:RegionInput)=>
  JSON.stringify([documentId,revision,region.pageId?`page:${region.pageId}`:`num:${region.pageNumber}`]);
const contentRefKey=(c:CadContent,idx:number)=>c.source?.targetId??`${c.kind}:${idx}:${c.matrix.join(',')}`;

/** Deduplicate page-level raw PDF vectors/text/OCR across multiple regions before encoding JSON (C00.11a / IR-212). */
export function compactArchiveForExport(archive:EngineeringProjectArchive):unknown{
  if(archive.regions.length<2)return archive;
  const sharedSources:Record<string,SharedSourceBucket>={};
  const getBucket=(key:string):SharedSourceBucket=>sharedSources[key]??(sharedSources[key]={paths:{},texts:{},ocr:{}});
  const compactRegions=archive.regions.map(entry=>{
    const acq=entry.document.base.acquired;
    const bKey=sourceBucketKey(acq.input);
    const bucket=getBucket(bKey);
    const pathRefs=acq.paths.map(p=>{if(!bucket.paths[p.id])bucket.paths[p.id]=p;return p.id;});
    const textRefs=acq.text.map(t=>{if(!bucket.texts[t.id])bucket.texts[t.id]=t;return t.id;});
    const ocrRefs=acq.ocr.map((c,i)=>{const id=contentRefKey(c,i);if(!bucket.ocr[id])bucket.ocr[id]=c;return id;});
    return {
      key:entry.key,
      document:{
        ...entry.document,
        base:{
          ...entry.document.base,
          // Raster trace IDs are crop-local. Keep their geometry with this exact region.
          acquired:{...acq,paths:[],text:[],ocr:[]},
          sourceBucket:bKey,pathRefs,textRefs,ocrRefs,
        },
      },
    };
  });
  return {...archive,sharedSources,regions:compactRegions};
}

const LEGACY_BULK_GEOMETRY_OMITTED = 'Bulk source geometry omitted in embedded fallback due to 16 MiB member limit; import the V3 recovery companion ZIP or reacquire from source PDF.';
const BULK_GEOMETRY_OMITTED = 'Bulk source geometry omitted to keep the project ZIP reopenable; import the V3 recovery companion ZIP or reacquire from the original PDF.';
export const isArchiveGeometryOmitted=(acquired:AcquiredRegion)=>acquired.archiveGeometryOmitted===true
  ||acquired.notes.includes(BULK_GEOMETRY_OMITTED)||acquired.notes.includes(LEGACY_BULK_GEOMETRY_OMITTED);
/** Retain 100% of V3 routes, edits, profiles, exclusions and templates while dropping bulky raw paths for oversized fallback exports (C00.11a). */
export function stripBulkSourceGeometry(archive:EngineeringProjectArchive):EngineeringProjectArchive{
  return {
    ...archive,
    regions:archive.regions.map(entry=>({
      ...entry,
      document:{
        ...entry.document,
        base:{
          ...entry.document.base,
          acquired:{
            ...entry.document.base.acquired,
            paths:[],text:[],ocr:[],raster:[],
            archiveGeometryOmitted:true,
            notes:[...entry.document.base.acquired.notes,BULK_GEOMETRY_OMITTED],
          } satisfies AcquiredRegion,
        },
      },
    })),
  };
}

// JSON otherwise silently drops a user's explicit removal of a recognized length or attribute.
export function encodeArchive(archive:EngineeringProjectArchive):string{
  return JSON.stringify(compactArchiveForExport(archive),(_key,value)=>value===undefined?null:value);
}
function reviveDocument(x:unknown,warnings:string[]):EditDocument{
  if(!object(x)||!result(x.base)||!object(x.overlay)||!object(x.options)||!finite(x.serial))throw Error('Unreadable V3 region.');
  const o=x.overlay;
  if(!object(o.replacements)||!Object.values(o.replacements).every(route)||!strings(o.removed)||!object(o.attributes)||!object(o.lengths)||!object(o.componentKinds))throw Error('Unreadable V3 edits.');
  if(o.retiredRoutes!==undefined&&(!Array.isArray(o.retiredRoutes)||!o.retiredRoutes.every(route)))throw Error('Unreadable retired routes.');
  if(o.clearedMaterialLinks!==undefined&&!strings(o.clearedMaterialLinks))throw Error('Unreadable cleared material links.');
  if(o.clearedCoordinateLinks!==undefined&&!strings(o.clearedCoordinateLinks))throw Error('Unreadable cleared coordinate links.');
  const region=x.base.acquired.input.region as Record<string,unknown>;
  if(region.recognition!==undefined){
    const recWarnings:string[]=[];
    const sanitized=sanitizeRegionRecognition(region.recognition,recWarnings);
    warnings.push(...recWarnings);
    if(sanitized)region.recognition=sanitized;else delete region.recognition;
  }
  const section=x.base.section;
  if(section!==undefined&&section!==null){
    // Cached results from an opened project are advisory. Do not render invalid
    // entries, or evidence copied from a different region or non-section profile.
    const pathIds=new Set(x.base.acquired.paths.map(p=>p.id));
    const ring=(r:unknown)=>object(r)&&typeof r.sourcePathId==='string'&&pathIds.has(r.sourcePathId)
      &&finite(r.radiusPt)&&r.radiusPt>0;
    if(x.base.profile.view!=='section'||x.base.profile.sectionCutConfirmed!==true
      ||region.view!=='section'||!object(region.recognition)||region.recognition.sectionCutConfirmed!==true
      ||!object(section)||!Array.isArray(section.candidates)||section.candidates.length>pathIds.size
      ||!section.candidates.every(c=>object(c)&&typeof c.id==='string'&&point(c.center)
        &&ring(c.outer)&&ring(c.inner)&&c.provenance==='native-vector-concentric-outlines')){
      delete (x.base as unknown as Record<string,unknown>).section;
      if(x.base.profile.view==='section') x.base.notes=['Section evidence not restored. Reprocess this region from the original PDF.'];
    }
  }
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
function expandSharedSources(entry:Record<string,unknown>,sharedSources:Record<string,unknown>|undefined){
  if(!sharedSources||!object(entry.document)||!object(entry.document.base))return entry.document;
  const base=entry.document.base as Record<string,unknown>;
  const bucketKey=typeof base.sourceBucket==='string'?base.sourceBucket:undefined;
  const bucket=bucketKey&&object(sharedSources[bucketKey])?(sharedSources[bucketKey] as Record<string,Record<string,unknown>>):undefined;
  if(!bucket||!object(base.acquired))return entry.document;
  const acq=base.acquired as Record<string,unknown>;
  const hydrate=(refs:unknown,dict:Record<string,unknown>|undefined,existing:unknown)=>
    Array.isArray(refs)&&dict?refs.flatMap(id=>typeof id==='string'&&dict[id]?[dict[id]]:[]):existing;
  const nextAcq={
    ...acq,
    paths:hydrate(base.pathRefs,bucket.paths,acq.paths),
    text:hydrate(base.textRefs,bucket.texts,acq.text),
    ocr:hydrate(base.ocrRefs,bucket.ocr,acq.ocr),
    raster:hydrate(base.rasterRefs,bucket.raster,acq.raster),
  };
  const nextBase:Record<string,unknown>={...base,acquired:nextAcq};
  delete nextBase.sourceBucket;delete nextBase.pathRefs;delete nextBase.textRefs;delete nextBase.ocrRefs;delete nextBase.rasterRefs;
  return {...entry.document,base:nextBase};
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
    const shared=object(parsed.sharedSources)?(restore(parsed.sharedSources) as Record<string,unknown>):undefined;
    for(const entry of parsed.regions){
      try{
        if(!object(entry))throw Error('Unreadable region.');
        const expanded=expandSharedSources(entry,shared);
        const doc=reviveDocument(restore(expanded),notes);
        regions.push({key:regionStorageKey(doc.base),document:doc});
      }catch(e){notes.push(String(e));}
    }
    return {archive:{version:1,documentId:parsed.documentId,regions},notes};
  }
  // Earlier V3 JSON export contained only the active edit document.
  const doc=reviveDocument(restore(parsed),notes);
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
