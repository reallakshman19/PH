import {executeDependencyJob,type DependencyJob,type DependencyResponse} from './dependencyProtocol';
const scope=self as unknown as {onmessage:(event:MessageEvent<{id:number;job:DependencyJob}>)=>void;postMessage:(value:DependencyResponse)=>void};
scope.onmessage=({data:{id,job}})=>{
  try{scope.postMessage({id,project:executeDependencyJob(job)});}
  catch(error){scope.postMessage({id,error:String(error)});}
};
