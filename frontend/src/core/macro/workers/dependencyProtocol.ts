import {mergeWorkflowProjects,remapWorkflowProject,type WorkflowProjectDependencies} from '../workflowProjectDependencies';
export type DependencyJob=
  |{kind:'remap';project:WorkflowProjectDependencies;mapping:Array<[number,number]>}
  |{kind:'merge';base:WorkflowProjectDependencies;donor:WorkflowProjectDependencies};
export type DependencyResponse={id:number;project:WorkflowProjectDependencies|undefined}|{id:number;error:string};
export function executeDependencyJob(job:DependencyJob):WorkflowProjectDependencies|undefined{
  if(job.kind==='merge')return mergeWorkflowProjects(job.base,job.donor);
  const map=new Map(job.mapping);
  return remapWorkflowProject(job.project,index=>map.get(index));
}
