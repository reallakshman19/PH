import {raceWithAbort,throwIfAborted,isOperationCancelledError} from '@/core/cancellation/operationCancellation';
import {workflowWorkerScheduler} from '@/core/execution/workflowWorkerScheduler';
import {executeDependencyJob,type DependencyJob,type DependencyResponse} from './dependencyProtocol';
import type {WorkflowProjectDependencies} from '../workflowProjectDependencies';

/** Lazy, per-workflow dependency worker. PDF and Writer asset buffers are
 * deliberately absent from this protocol. No background task at app startup. */
export class WorkflowDependencyExecution{
  private worker?:Worker;
  private unavailable=false;
  private closed=false;
  private sequence=0;
  private tail:Promise<unknown>=Promise.resolve();
  private pending?: (error:Error)=>void;
  private warnings:string[]=[];
  takeWarnings(){return this.warnings.splice(0);}
  async remap(project:WorkflowProjectDependencies|undefined,mapping:Array<[number,number]>,signal?:AbortSignal,identity=false){
    if(!project||identity)return project;
    return this.run({kind:'remap',project,mapping},signal);
  }
  async merge(base:WorkflowProjectDependencies|undefined,donor:WorkflowProjectDependencies|undefined,signal?:AbortSignal){
    if(!base||!donor)return base??donor;
    return this.run({kind:'merge',base,donor},signal);
  }
  private run(job:DependencyJob,signal?:AbortSignal):Promise<WorkflowProjectDependencies|undefined>{
    const task=this.tail.then(()=>this.execute(job,signal));
    this.tail=task.catch(()=>undefined);
    return raceWithAbort(task,signal,'queued dependency transfer');
  }
  async rotate(project:WorkflowProjectDependencies,rotations:import('../workflowProjectRotation').WorkflowRotation[],signal?:AbortSignal){
    return this.run({kind:'rotate',project,rotations},signal);
  }
  private async execute(job:DependencyJob,signal?:AbortSignal):Promise<WorkflowProjectDependencies|undefined>{
    throwIfAborted(signal,'dependency transfer');
    if(this.closed)throw Error('Dependency execution closed.');
    if(typeof Worker!=='undefined'&&!this.unavailable){
      try{
        return await workflowWorkerScheduler.run('workflow dependency worker',signal,async()=>{
          if(this.closed)throw Error('Dependency execution closed.');
          const worker=this.worker??=new Worker(new URL('./dependency.worker.ts',import.meta.url),{type:'module'});
          const id=++this.sequence;
          const response=await raceWithAbort(new Promise<DependencyResponse>((resolve,reject)=>{
            this.pending=reject;
            worker.onmessage=(event:MessageEvent<DependencyResponse>)=>{if(event.data.id===id)resolve(event.data);};
            worker.onerror=event=>reject(Error(event.message||'Dependency worker unavailable.'));
            worker.onmessageerror=()=>reject(Error('Dependency worker response could not be decoded.'));
            worker.postMessage({id,job});
          }),signal,'dependency transfer',()=>this.reset());
          if('error' in response)throw Error(response.error);
          return response.project;
        });
      }catch(error){
        this.reset();throwIfAborted(signal,'dependency transfer');
        if(isOperationCancelledError(error)||this.closed)throw error;
        this.unavailable=true;this.warnings.push('Dependency worker unavailable; existing project transfer engine used: '+String(error));
      }finally{this.pending=undefined;}
    }
    throwIfAborted(signal,'dependency transfer');
    return executeDependencyJob(job);
  }
  private reset(){const reject=this.pending;this.pending=undefined;this.worker?.terminate();this.worker=undefined;reject?.(Error('Dependency worker retired.'));}
  dispose(){this.closed=true;this.reset();}
}
