import {computeFileHash} from '@/core/document/fileHash';

/** Content-addressed, immutable native annotation backing. Never put binary
 * content or data URIs in annotation checkpoints. OPFS persists across reloads;
 * memory remains a session fallback when independent storage is unavailable. */
const memory=new Map<string,Uint8Array>();
const validId=(id:string)=>/^[a-f0-9]{64}$/.test(id);
const OWNERSHIP_LOCK='docplane-native-clipboard-ownership-v1';
type Ownership={ready:Promise<boolean>;release:()=>void};
let ownership:Ownership|undefined;
const liveScopes=new Set<string>();
let operations=0;
const demanded=()=>operations>0||liveScopes.size>0;
export function hasNativeResourceReferences(items:readonly {data?:{nativeCopySource?:{assetId?:string}}}[]):boolean{
  return items.some(item=>Boolean(item.data?.nativeCopySource?.assetId));
}
function acquire():Promise<boolean>{
  if(ownership)return ownership.ready;
  const locks=globalThis.navigator?.locks;
  if(!locks?.request)return Promise.resolve(false);
  let finish!:()=>void;
  const released=new Promise<void>(resolve=>{finish=resolve;});
  const slot:Ownership={ready:Promise.resolve(false),release:finish};
  ownership=slot;
  slot.ready=new Promise<boolean>(resolve=>{
    try{
      void locks.request(OWNERSHIP_LOCK,{mode:'shared'},async lock=>{
        resolve(Boolean(lock));
        if(lock)await released;
      }).catch(()=>{if(ownership===slot)ownership=undefined;resolve(false);});
    }catch{if(ownership===slot)ownership=undefined;resolve(false);}
  });
  return slot.ready;
}
function releaseIfUnused(){
  if(!demanded()&&ownership){const old=ownership;ownership=undefined;old.release();}
}
/** Register live references synchronously and release the last dependency. */
export function setNativeResourceReferenceScope(scope:string,active:boolean):void{
  if(active){liveScopes.add(scope);void acquire();}
  else{liveScopes.delete(scope);releaseIfUnused();}
}
export async function withNativeResourceOperation<T>(work:()=>Promise<T>):Promise<T>{
  operations++;
  try{await acquire();return await work();}
  finally{operations--;releaseIfUnused();}
}
async function directory(create:boolean){
  if(!globalThis.navigator?.storage?.getDirectory)throw new Error('Native clipboard storage unavailable.');
  return (await navigator.storage.getDirectory()).getDirectoryHandle('docplane-native-clipboard',{create});
}
export async function retainNativeClipboardSource(bytes:Uint8Array):Promise<{assetId:string;persistent:boolean}>{
  return withNativeResourceOperation(async()=>{
  const assetId=await computeFileHash(bytes);
  const captured=Uint8Array.from(bytes);
  memory.set(assetId,captured);
  try{
    const work=async()=>{
      const dir=await directory(true);
      const handle=await dir.getFileHandle(assetId+'.pdf',{create:true});
      const file=await handle.getFile();
      if(file.size&&await computeFileHash(await file.arrayBuffer())===assetId)return;
      const stream=await handle.createWritable();
      try{await stream.write(Uint8Array.from(captured).buffer);await stream.close();}
      catch(cause){try{await stream.abort();}catch{/* keep committed bytes */}throw cause;}
    };
    const locks=globalThis.navigator?.locks;
    if(locks)await locks.request('docplane-native-clipboard:'+assetId,work);else await work();
    memory.delete(assetId);
    return {assetId,persistent:true};
  }catch{return {assetId,persistent:false};}
  });
}
export async function loadNativeClipboardSource(assetId:string):Promise<Uint8Array>{
  if(!validId(assetId))throw new Error('Invalid native clipboard asset identity.');
  return withNativeResourceOperation(async()=>{
  const cached=memory.get(assetId);
  if(cached)return Uint8Array.from(cached);
  const file=await (await (await directory(false)).getFileHandle(assetId+'.pdf')).getFile();
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(await computeFileHash(bytes)!==assetId)throw new Error('Native clipboard source bytes changed.');
  return bytes;
  });
}

/** Retry failed independent storage only for memory-backed resources. A
 * successful retry releases the memory copy after the committed hash matches. */
export async function ensureNativeClipboardSourcePersistent(assetId:string):Promise<boolean>{
  const bytes=memory.get(assetId);
  if(!bytes){
    await loadNativeClipboardSource(assetId);
    return true;
  }
  const retained=await retainNativeClipboardSource(bytes);
  if(retained.assetId!==assetId)throw new Error('Native clipboard backing identity changed.');
  return retained.persistent;
}

/** Non-destructive storage inventory used by reachability and support tools.
 * Include memory fallback records, even when the independent store is down. */
export async function listNativeClipboardSourceInventory():Promise<{
  records:{assetId:string;byteLength:number;storage:'memory'|'persistent';lastModified?:number}[];warnings:string[];
}>{
  const records=new Map<string,{assetId:string;byteLength:number;storage:'memory'|'persistent';lastModified?:number}>();
  const warnings:string[]=[];
  for(const [assetId,bytes] of memory)records.set(assetId,{assetId,byteLength:bytes.byteLength,storage:'memory'});
  try{
    const dir=await directory(false);
    const entries=(dir as unknown as {entries?:()=>AsyncIterable<[string,FileSystemHandle]>}).entries;
    if(!entries)throw new Error('Native resource inventory unavailable.');
    for await(const [name,handle] of entries.call(dir)){
      if(!name.endsWith('.pdf')||!validId(name.slice(0,-4))||handle.kind!=='file')continue;
      const assetId=name.slice(0,-4);
      try{
        const file=await (handle as FileSystemFileHandle).getFile();
        if(file.size&&!records.has(assetId))records.set(assetId,{assetId,byteLength:file.size,storage:'persistent',lastModified:file.lastModified});
        else if(!file.size)warnings.push(assetId+': incomplete resource file retained.');
      }catch(cause){warnings.push(assetId+': '+String(cause));}
    }
  }catch(cause){if(!(cause instanceof DOMException&&cause.name==='NotFoundError'))warnings.push(String(cause));}
  return {records:[...records.values()].sort((a,b)=>a.assetId.localeCompare(b.assetId)),warnings};
}

export interface NativeClipboardCleanupResult{
  removed:string[];reclaimedBytes:number;retained:number;warnings:string[];
}
/** Destructive storage maintenance is optional and never an editor gate.
 * Hold the exclusive counterpart of the live-tab lease throughout the root
 * scan and deletion. Scan failures preserve all resources. */
export async function collectUnreferencedNativeClipboardSources(
  readRoots:()=>Promise<ReadonlySet<string>>,
  options:{maxDeletes?:number;minAgeMs?:number;now?:number}={},
):Promise<NativeClipboardCleanupResult>{
  const result:NativeClipboardCleanupResult={removed:[],reclaimedBytes:0,retained:0,warnings:[]};
  const locks=globalThis.navigator?.locks;
  if(!locks?.request){result.warnings.push('Cross-tab ownership is unavailable; resources retained.');return result;}
  if(demanded()){result.warnings.push('Native resources are currently referenced; cleanup deferred.');return result;}
  // Never wait on a live editing tab. A later explicit cleanup can retry.
  return locks.request(OWNERSHIP_LOCK,{mode:'exclusive',ifAvailable:true},async lock=>{
    if(!lock){result.warnings.push('A tab is using native resources; close resource-using tabs before cleanup.');return result;}
    try{
      const [inventory,roots]=await Promise.all([listNativeClipboardSourceInventory(),readRoots()]);
      result.retained=inventory.records.length;
      if(inventory.warnings.length){result.warnings.push(...inventory.warnings);return result;}
      const cutoff=(options.now??Date.now())-Math.max(0,options.minAgeMs??7*24*60*60*1000);
      const max=Math.max(1,Math.min(128,Math.floor(options.maxDeletes??32)||32));
      const candidates=inventory.records.filter(record=>record.storage==='persistent'&&!roots.has(record.assetId)
        &&record.lastModified!==undefined&&record.lastModified<=cutoff).slice(0,max);
      if(!candidates.length)return result;
      const dir=await directory(false);
      for(const candidate of candidates){
        if(demanded()){result.warnings.push('A resource operation started; cleanup deferred.');break;}
        try{
          const file=await (await dir.getFileHandle(candidate.assetId+'.pdf')).getFile();
          if(file.lastModified!==candidate.lastModified||file.size!==candidate.byteLength)continue;
          if(demanded()){result.warnings.push('A resource operation started; cleanup deferred.');break;}
          await dir.removeEntry(candidate.assetId+'.pdf');
          result.removed.push(candidate.assetId);result.reclaimedBytes+=file.size;result.retained--;
        }catch(cause){result.warnings.push(candidate.assetId+': '+String(cause));}
      }
    }catch(cause){result.warnings.push('Resource inventory incomplete; originals retained: '+String(cause));}
    return result;
  }).catch(cause=>({...result,warnings:[...result.warnings,String(cause)]}));
}
