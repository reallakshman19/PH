import {createDefaultTesseractRecognizer,createDefaultTesseractWorker,createTesseractJsEngine,type TesseractWorkerFactory,type TesseractWorkerLike} from './tesseractJsEngine';
import {raceWithAbort,throwIfAborted} from '@/core/cancellation/operationCancellation';
import {createOcrEngineRegistry} from './ocrEngineRegistry';
import {workflowWorkerScheduler} from '@/core/macro/workers/workflowWorkerScheduler';

/** One serial worker per workflow. Language changes, failures and cancellation
 * retire the worker; independent jobs never share mutable Tesseract parameters. */
export class TesseractRunLease {
  private worker?:TesseractWorkerLike;
  private language?:string;
  private closed=false;
  private tail:Promise<unknown>=Promise.resolve();
  private generation=0;
  private readonly recognizer=createDefaultTesseractRecognizer();
  private readonly factory:TesseractWorkerFactory;
  constructor(factory:TesseractWorkerFactory=createDefaultTesseractWorker){this.factory=factory;}
  readonly registry=createOcrEngineRegistry([createTesseractJsEngine({recognizer:{
    recognize:input=>{
      const task=this.tail.then(()=>workflowWorkerScheduler.run('workflow OCR worker',input.signal,async()=>{
        throwIfAborted(input.signal,'workflow OCR');
        if(this.closed)throw Error('Workflow OCR lease closed.');
        if(this.worker&&this.language!==input.language)await this.retire();
        try{
          if(!this.worker){
            const generation=this.generation;
            const startup=this.factory(input.language);
            const worker=await raceWithAbort(startup,input.signal,'start workflow OCR worker',()=>{void startup.then(late=>late.terminate()).catch(()=>undefined);});
            if(this.closed||generation!==this.generation){await worker.terminate().catch(()=>undefined);throw Error('Workflow OCR lease closed during startup.');}
            this.worker=worker;this.language=input.language;
          }
          const worker=this.worker;
          if(!worker)throw Error('OCR worker unavailable after startup.');
          const data=await raceWithAbort(this.recognizer.recognize({...input,worker}),input.signal,'workflow OCR recognition',()=>{void this.retire();});
          throwIfAborted(input.signal,'workflow OCR result');
          return data;
        }catch(error){await this.retire();throw error;}
      }));
      this.tail=task.catch(()=>undefined);
      return task;
    },
  }})]);
  private async retire(){
    this.generation++;
    const worker=this.worker;this.worker=undefined;this.language=undefined;
    if(worker)await worker.terminate().catch(()=>undefined);
  }
  async dispose(){this.closed=true;await this.retire();}
}
