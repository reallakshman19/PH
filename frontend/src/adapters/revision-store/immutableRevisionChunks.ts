import type {DocumentSource,DocumentSourceCapabilities} from '@/core/document-source/types';
import {assertDocumentSourceReadRange,assertDocumentSourceSize} from '@/core/document-source/validation';
import {raceWithAbort,throwIfAborted} from '@/core/cancellation/operationCancellation';

export interface ImmutableRevisionChunks{readonly size:number;readonly chunks:readonly Uint8Array[];readonly chunkBytes:number}
const DEFAULT_CHUNK_BYTES=256*1024;
const YIELD_BYTES=4*1024*1024;
const capabilities:Readonly<DocumentSourceCapabilities>=Object.freeze({randomAccess:true,immutableReads:true,persistent:false});
function equalBytes(a:Uint8Array,b:Uint8Array):boolean{
  if(a.length!==b.length)return false;
  // A fast aligned comparison is exact, not a hash or probabilistic match.
  if(a.byteOffset%4===0&&b.byteOffset%4===0){
    const n=Math.floor(a.length/4),av=new Uint32Array(a.buffer,a.byteOffset,n),bv=new Uint32Array(b.buffer,b.byteOffset,n);
    for(let i=0;i<n;i++)if(av[i]!==bv[i])return false;
    for(let i=n*4;i<a.length;i++)if(a[i]!==b[i])return false;
    return true;
  }
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
  return true;
}
/** Build a flat immutable chunk index. An identical chunk is shared with the
 * preceding revision by byte equality. There is no ancestor chain, no
 * prefix assumption, and no PDF serialization or content change. */
export async function captureRevisionChunks(source:DocumentSource,previous?:ImmutableRevisionChunks,signal?:AbortSignal,chunkBytes=DEFAULT_CHUNK_BYTES):Promise<ImmutableRevisionChunks>{
  const size=await raceWithAbort(source.size(),signal,'read revision size');
  assertDocumentSourceSize(source.id,size);
  const chunks:Uint8Array[]=[];
  let sinceYield=0;
  for(let offset=0;offset<size;offset+=chunkBytes){
    throwIfAborted(signal,'capture revision chunk');
    const length=Math.min(chunkBytes,size-offset);
    const raw=await raceWithAbort(source.read(offset,length),signal,'capture revision range');
    if(raw.byteLength!==length)throw Error('Revision source returned an incomplete range.');
    const candidate=previous?.chunkBytes===chunkBytes?previous.chunks[chunks.length]:undefined;
    chunks.push(candidate&&equalBytes(candidate,raw)?candidate:Uint8Array.from(raw));
    sinceYield+=length;
    // Only fallback-memory commits need this loop; yield periodically in
    // browsers instead of monopolizing interaction on large documents.
    if(sinceYield>=YIELD_BYTES&&typeof window!=='undefined'){
      sinceYield=0;await raceWithAbort(new Promise<void>(resolve=>setTimeout(resolve,0)),signal,'yield revision capture');
    }
  }
  throwIfAborted(signal,'capture revision completion');
  return {size,chunkBytes,chunks};
}
/** A reopened source shares private chunks, but every read allocates only the
 * requested caller-owned range. Removing a revision never invalidates a
 * source already opened or another revision sharing its chunks. */
export class ChunkedRevisionSource implements DocumentSource{
  readonly kind='memory' as const;
  readonly capabilities=capabilities;
  readonly id:string;
  private readonly revision:ImmutableRevisionChunks;
  constructor(id:string,revision:ImmutableRevisionChunks){this.id=id;this.revision=revision;}
  async size(){return this.revision.size;}
  async read(offset:number,length:number):Promise<Uint8Array>{
    const {size,chunks,chunkBytes}=this.revision;
    assertDocumentSourceReadRange(this.id,size,offset,length);
    const out=new Uint8Array(length);
    let at=offset,written=0;
    while(written<length){
      const index=Math.floor(at/chunkBytes),chunk=chunks[index],local=at-index*chunkBytes,n=Math.min(length-written,chunk.length-local);
      out.set(chunk.subarray(local,local+n),written);written+=n;at+=n;
    }
    return out;
  }
}
