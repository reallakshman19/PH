import {useEffect,useMemo,useState} from 'react';
import type {PDFDocumentProxy,PDFPageProxy} from 'pdfjs-dist';
import type {SourceScenePreview} from '@/core/cad-modeling/sourceSceneStore';
import type {SourceRegion} from '@/core/engineering-workspace/sourceRegions';
import {recoverNativeSourceScope} from '@/core/engineering-v3/sourceNativeSession';
import {isDocumentMutationOwnerCurrent} from '@/core/session/mutationOwner';
import EngineeringV3Workspace from './EngineeringV3Workspace';

/** The old whole-page launcher still supplies its PDF scene; the editor and
 * transactions are V3. Keep the old PDF viewport and placement basis intact. */
export default function WholePdfCanvasV3({document,source,onLocateSourcePath}:{
  document:PDFDocumentProxy;source:SourceScenePreview;
  onLocateSourcePath?:(preview:SourceScenePreview,pathId:string)=>void;
}){
  const [opened,setOpened]=useState<{page:PDFPageProxy;note?:string}>();
  const [error,setError]=useState('');
  const [attempt,setAttempt]=useState(0);
  const region=useMemo<SourceRegion>(()=>({
    id:'v3-page-'+source.scene.pageNumber,
    pageNumber:source.scene.pageNumber,
    pageId:source.owner.session.pageGraph?.pages[source.scene.pageNumber-1]?.pageId,
    name:'Whole page '+source.scene.pageNumber,
    rect:source.scene.region,
    view:'unknown',scale:'unknown',lines:'unknown',
  }),[source]);
  useEffect(()=>{
    const ctl=new AbortController();
    void Promise.all([document.getPage(region.pageNumber),recoverNativeSourceScope(source,region,ctl.signal)])
      .then(([page,recovered])=>{
        if(ctl.signal.aborted||!isDocumentMutationOwnerCurrent(source.owner))return;
        setOpened({page,note:recovered.restored?('Restored '+recovered.restored+' matching CAD edits into V3.'):
          recovered.localRecoveryUnavailable?'Local recovery could not be checked. Legacy edits were not automatically imported.':undefined});
      }).catch(e=>{if(!ctl.signal.aborted)setError(e instanceof Error?e.message:String(e));});
    return()=>ctl.abort();
  },[document,region,source,attempt]);
  if(error)return <div role="alert">{error} <button type="button" onClick={()=>{setError('');setAttempt(n=>n+1);}}>Retry</button></div>;
  if(!opened)return <p role="status">Opening whole page in Canvas V3…</p>;
  return <>
    {opened.note&&<p role="status" className="px-2 text-xs">{opened.note}</p>}
    <EngineeringV3Workspace document={document} page={opened.page} owner={source.owner}
      region={region} reference={source.reference} nativeEntry={source} cameraKey={source}
      onLocateSourcePath={onLocateSourcePath}/>
  </>;
}
