import {mergeWorkflowProjects,remapWorkflowProject,type WorkflowProjectDependencies} from '../workflowProjectDependencies';
import {rotateWorkflowProject,type WorkflowRotation} from '../workflowProjectRotation';
export type DependencyJob=
  |{kind:'rotate';project:WorkflowProjectDependencies;rotations:WorkflowRotation[]}
  |{kind:'remap';project:WorkflowProjectDependencies;mapping:Array<[number,number]>}
  |{kind:'merge';base:WorkflowProjectDependencies;donor:WorkflowProjectDependencies};
export type DependencyResponse={id:number;project:WorkflowProjectDependencies|undefined}|{id:number;error:string};
export function executeDependencyJob(job:DependencyJob):WorkflowProjectDependencies|undefined{
  if(job.kind==='rotate')return rotateWorkflowProject(job.project,job.rotations);
  if(job.kind==='merge')return mergeWorkflowProjects(job.base,job.donor);
  const map=new Map(job.mapping);
  return remapWorkflowProject(job.project,index=>map.get(index));
}
