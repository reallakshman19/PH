import { inspectNativeTableStructure,type NativeTableStructureRequest } from './nativeTableStructure';
self.onmessage=async ({data}:MessageEvent<NativeTableStructureRequest>)=>{
 try{self.postMessage({value:await inspectNativeTableStructure(data)});}
 catch(error){self.postMessage({error:error instanceof Error?error.message:String(error)});}
};
