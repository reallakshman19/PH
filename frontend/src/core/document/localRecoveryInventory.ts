/** Read committed recovery files without trusting their contents as edit
 * authority. Invalid files remain intact and are reported independently. */
export interface LocalRecoveryInventory<T> {
  records: {name:string;value:T}[];
  warnings:string[];
}

export async function readLocalRecoveryInventory<T>(
  dir:FileSystemDirectoryHandle,
  match:(name:string)=>boolean,
  parse:(raw:string)=>T,
):Promise<LocalRecoveryInventory<T>> {
  const result:LocalRecoveryInventory<T>={records:[],warnings:[]};
  // Directory iteration is available in OPFS, but not all TS DOM lib versions
  // declare it. Keep the browser capability check at the storage boundary.
  const entries=(dir as unknown as {entries?:()=>AsyncIterable<[string,FileSystemHandle]>}).entries;
  if(!entries)throw new Error('Recovery directory enumeration unavailable.');
  for await(const [name,handle] of entries.call(dir)){
    if(!match(name)||handle.kind!=='file')continue;
    try{
      const file=await (handle as FileSystemFileHandle).getFile();
      if(!file.size)continue;
      result.records.push({name,value:parse(await file.text())});
    }catch(cause){result.warnings.push(name+': '+String(cause));}
  }
  result.records.sort((a,b)=>a.name.localeCompare(b.name));
  return result;
}
