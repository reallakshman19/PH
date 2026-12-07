import {PdfLibMutationEngine,type PdfLibMutationSession} from '@/adapters/pdf-mutation/PdfLibMutationEngine';
import type {PdfMutationCommitResult} from '@/core/pdf-mutation/types';
import {requestsIncrementalCheckpoint,type WorkflowPdfOperation} from './calloutWriteProtocol';

/** The same session runs in the worker and in configured main-thread recovery.
 * Only bytes accepted by the caller are eligible for parsed-session reuse. */
export class RetainedWorkflowPdfSession{
  private session?:PdfLibMutationSession;
  private revision?:Uint8Array;
  private closed=false;
  async execute(source:Uint8Array,operation:WorkflowPdfOperation,signal?:AbortSignal):Promise<PdfMutationCommitResult & {warnings?:string[]}>{
    if(this.closed)throw Error('PDF workflow session closed.');
    try{
      if(!this.session||this.revision!==source){
        this.reset();
        const session=await new PdfLibMutationEngine().open({bytes:source,signal});
        if(this.closed){session.dispose();throw Error('PDF workflow session closed during open.');}
        this.session=session;this.revision=source;
      }
      const session=this.session;
      session.setOperationSignal(signal);
      if(operation.kind==='annotations'){
        // The specialized annotation writer relies on exact serialized native
        // resource identity. Materialize at this boundary and discard the
        // old parsed session, rather than bypass its appearance safeguards.
        const pageCount=session.pageCount;
        this.reset();
        const {writeNativePdfAnnotations}=await import('@/core/pdf-annotations/nativeAnnotationWriter');
        const result=await writeNativePdfAnnotations(source,operation.annotations);
        if(this.closed)throw Error('PDF workflow session closed during annotation mutation.');
        return {bytes:result.bytes,pageCount};
      }
      if(operation.kind==='extract'){const result=await session.extractPages(operation.pages,operation.rebindOwners??true);return {...result,warnings:session.takeDependencyWarnings()};}
      const rotationBases=operation.kind==='rotate'&&operation.captureBasis?await session.readWorkflowRotationBases(operation.pages,operation.degrees):undefined;
      let result:PdfMutationCommitResult;
      let warnings:string[]|undefined;
      if(operation.kind==='callouts')result=await session.drawProfessionalCallouts(operation.ops,source,operation.serialization);
      else{
        // Deletions and context-rebuilding operations use full checkpoints.
        // The existing incremental writer is used only for in-place edits.
        const incremental=requestsIncrementalCheckpoint(operation);
        const baseline=incremental?session.beginIncrementalCheckpoint(source):null;
        switch(operation.kind){
          case 'rotate':session.rotatePages(operation.pages,operation.degrees);break;
          case 'reorder':await session.reorderPages(operation.order);break;
          case 'remove':await session.removePages(operation.pages);break;
          case 'duplicate':await session.duplicatePages(operation.pages);break;
          case 'insert-blank':for(const index of operation.indices)session.insertBlankPage(index,operation.size);break;
          case 'insert':await session.insertPdf(operation.at,operation.donor);break;
          case 'append':await session.appendPdfs(operation.donors);break;
          case 'replace':await session.replacePage(operation.at,operation.donor,operation.donorPage);break;
          case 'text':await session.drawWorkflowText(operation.options);break;
          case 'image':await session.drawWorkflowImage(operation.options);break;
          case 'mask':await session.drawWorkflowMask(operation.options);break;
          case 'deferred':for(const edit of operation.edits){
            switch(edit.kind){
              case 'rotate':session.rotatePages(edit.pages,edit.degrees);break;
              case 'image':await session.drawWorkflowImage(edit.options);break;
              case 'text':await session.drawWorkflowText(edit.options);break;
              case 'reorder':await session.reorderPages(edit.order);break;
              case 'remove':await session.removePages(edit.pages);break;
              case 'duplicate':await session.duplicatePages(edit.pages);break;
              case 'insert-blank':for(const at of edit.indices)session.insertBlankPage(at,edit.size);break;
            }
          }break;
          case 'header-footer':warnings=(await session.applyHeaderFooter(operation.pages,operation.resources)).warnings;break;
        }
        result=operation.kind==='duplicate'
          ? await session.checkpoint(baseline,{duplicateSourceBytes:source.byteLength})
          : await session.checkpoint(baseline);
      }
      if(this.closed)throw Error('PDF workflow session closed during mutation.');
      this.revision=result.bytes;return {...result,rotationBases,warnings:[...(warnings??[]),...session.takeDependencyWarnings()]};
    }catch(error){this.reset();throw error;}
  }
  reset(){this.session?.dispose();this.session=undefined;this.revision=undefined;}
  dispose(){this.closed=true;this.reset();}
}
