import {computeFileHash} from '@/core/document/fileHash';

/** Content-addressed, immutable native annotation backing. Never put binary
 * content or data URIs in annotation checkpoints. OPFS persists across reloads;
 * memory remains a session fallback when independent storage is unavailable. */
const memory=new Map<string,Uint8Array>();
const validId=(id:string)=>/^[a-f0-9]{64}$/.test(id);
async function directory(create:boolean){
  if(!globalThis.navigator?.storage?.getDirectory)throw new Error('Native clipboard storage unavailable.');
  return (await navigator.storage.getDirectory()).getDirectoryHandle('docplane-native-clipboard',{create});
}
export async function retainNativeClipboardSource(bytes:Uint8Array):Promise<{assetId:string;persistent:boolean}>{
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
}
export async function loadNativeClipboardSource(assetId:string):Promise<Uint8Array>{
  if(!validId(assetId))throw new Error('Invalid native clipboard asset identity.');
  const cached=memory.get(assetId);
  if(cached)return Uint8Array.from(cached);
  const file=await (await (await directory(false)).getFileHandle(assetId+'.pdf')).getFile();
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(await computeFileHash(bytes)!==assetId)throw new Error('Native clipboard source bytes changed.');
  return bytes;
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
  records:{assetId:string;byteLength:number;storage:'memory'|'persistent'}[];warnings:string[];
}>{
  const records=new Map<string,{assetId:string;byteLength:number;storage:'memory'|'persistent'}>();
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
        if(file.size&&!records.has(assetId))records.set(assetId,{assetId,byteLength:file.size,storage:'persistent'});
        else if(!file.size)warnings.push(assetId+': incomplete resource file retained.');
      }catch(cause){warnings.push(assetId+': '+String(cause));}
    }
  }catch(cause){if(!(cause instanceof DOMException&&cause.name==='NotFoundError'))warnings.push(String(cause));}
  return {records:[...records.values()].sort((a,b)=>a.assetId.localeCompare(b.assetId)),warnings};
}
