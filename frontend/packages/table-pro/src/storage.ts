/** Optional browser recovery. Explicit file save remains independent of this service. */
export interface RecoverySnapshot {savedAt:number;json:string}
export class BrowserRecoveryStore {
 private connection?:Promise<IDBDatabase>;
 private tail:Promise<unknown>=Promise.resolve();
 private readonly factory?:IDBFactory;
 private readonly name:string;
 constructor(factory?:IDBFactory,name='table-pro-recovery'){this.name=name;try{this.factory=factory??globalThis.indexedDB;}catch{this.factory=undefined;}}
 private open(){if(!this.connection)this.connection=new Promise<IDBDatabase>((resolve,reject)=>{if(!this.factory){reject(Error('IndexedDB unavailable'));return;}const req=this.factory.open(this.name,1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('snapshots'))req.result.createObjectStore('snapshots');};req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>{db.close();this.connection=undefined;};resolve(db);};req.onerror=()=>reject(req.error??Error('Recovery database unavailable'));req.onblocked=()=>reject(Error('Recovery database upgrade delayed'));}).catch(e=>{this.connection=undefined;throw e;});return this.connection;}
 async read():Promise<RecoverySnapshot|undefined>{const db=await this.open();return new Promise((resolve,reject)=>{const tx=db.transaction('snapshots','readonly'),req=tx.objectStore('snapshots').get('active');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);tx.onabort=()=>reject(tx.error);});}
 write(snapshot:RecoverySnapshot):Promise<void>{const work=async()=>{const db=await this.open();await new Promise<void>((resolve,reject)=>{const tx=db.transaction('snapshots','readwrite'),store=tx.objectStore('snapshots'),req=store.get('active');req.onsuccess=()=>{const prior=req.result as RecoverySnapshot|undefined;if(!prior||snapshot.savedAt>=prior.savedAt)store.put(snapshot,'active');};tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error??Error('Recovery write aborted'));tx.onerror=()=>reject(tx.error??Error('Recovery write failed'));});};const result=this.tail.then(work,work);this.tail=result.catch(()=>{});return result;}
}
