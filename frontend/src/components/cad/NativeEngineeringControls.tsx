import {useState} from 'react';
import type {NativePathEntity} from '@/core/engineering-canvas/pathScene';
import type {SourceRegion} from '@/core/engineering-workspace/sourceRegions';
import type {SourceScenePreview} from '@/core/cad-modeling/sourceSceneStore';
import {calibrationForRegion} from '@/core/engineering-canvas/cadMeasurement';
import {nativeEngineeringSnapshot,reviewNativeNts} from '@/core/engineering-canvas/engineeringBridge';
import {useCanvasPresentation} from '@/core/cad-modeling/canvasPresentation';
import {transferCadSnapshot} from '@/core/engineering-workspace/store';
import {DEFAULT_NTS_JOIN_MM,joinKey,type JoinCandidate} from '@/core/pipe-join/ntsJoin';
import {guidedNtsIssue} from '@/core/engineering-workspace/guidedPipePreview';

export function NativeEngineeringControls({preview,region,entities,onEditAction}:{
  preview:SourceScenePreview;region?:SourceRegion;entities:readonly NativePathEntity[];onEditAction:()=>void;
}){
  const [tag,setTag]=useState('');
  const [bore,setBore]=useState('');
  const [elevation,setElevation]=useState('');
  const [limit,setLimit]=useState(String(DEFAULT_NTS_JOIN_MM));
  const [notice,setNotice]=useState('');
  const [review,setReview]=useState<{basis:readonly NativePathEntity[];candidates:JoinCandidate[];count:number;unsupported:number;limited:boolean}>();
  const same=review&&review.basis.length===entities.length&&review.basis.every((e,i)=>e.renderShape===entities[i].renderShape&&e.dx===entities[i].dx&&e.dy===entities[i].dy&&e.shape.id===entities[i].shape.id);
  const cal=calibrationForRegion(region);
  const scope=region?.rect??preview.scene.region;
  const nts=region&&!guidedNtsIssue(region);
  const button='rounded border px-1.5 py-1 disabled:opacity-50';
  function gaps(){
    try{
      if(!region)throw Error('Select a declared NTS centerline region.');
      const data=reviewNativeNts(entities,region,Number(limit));
      setReview({...data,basis:entities});setNotice('');
    }catch(e){setReview(undefined);setNotice(e instanceof Error?e.message:String(e));}
  }
  function transfer(pipe:boolean,show3d=false){
    try{
      if(entities.length!==1)throw Error('Select one visible path.');
      if(pipe&&(!cal||!bore.trim()||!elevation.trim()))throw Error('Use a calibrated region and enter bore and elevation.');
      const input=nativeEngineeringSnapshot(entities[0],scope,preview.scene.pageNumber,tag,pipe&&cal?{calibration:cal,boreMm:Number(bore),elevationZ:Number(elevation)}:undefined);
      const saved=transferCadSnapshot(preview.owner,input);
      onEditAction();setNotice('Transferred editable snapshot '+saved.id+'. Re-transfer after geometry changes.');
      if(pipe&&show3d)useCanvasPresentation.getState().showGeometry([saved.id],'piping',preview.scene.pageNumber);
    }catch(e){setNotice(e instanceof Error?e.message:String(e));}
  }
  if(!entities.length)return null;
  return <details className="border-t pt-1">
    <summary>Engineering / MTO · {entities.length} selected</summary>
    {nts&&<div className="flex flex-wrap gap-1 items-center">
      <label>Sheet gap (mm) <input className="w-16 rounded border" type="number" step="any" value={limit} onChange={e=>{setLimit(e.target.value);setReview(undefined);}}/></label>
      <button type="button" className={button} onClick={gaps}>Review NTS gaps</button>
      <span>Selected centerline candidates only; no physical lengths or automatic joins.</span>
      {same&&review&&<div className="w-full">
        {review.count} paths · {review.unsupported} unsupported · {review.limited?'Comparison budget reached; narrow selection.':review.candidates.length+' gap candidates'}
        <ul>{review.candidates.map(c=><li key={joinKey(c)}>{c.a.annotationId} ↔ {c.b.annotationId}: {c.gapMm.toFixed(2)} sheet mm · {c.reason}</li>)}</ul>
      </div>}
    </div>}
    {!preview.standalone&&entities.length===1&&<div className="flex flex-wrap items-center gap-1">
      <label>Tag <input className="w-28 rounded border" value={tag} onChange={e=>setTag(e.target.value)}/></label>
      <button type="button" className={button} onClick={()=>transfer(false)}>Transfer CAD shape to MTO</button>
      {cal&&region?.lines==='centerline'&&<>
        <label>Bore (mm) <input className="w-16 rounded border" type="number" step="any" value={bore} onChange={e=>setBore(e.target.value)}/></label>
        <label>Elevation Z (mm) <input className="w-20 rounded border" type="number" step="any" value={elevation} onChange={e=>setElevation(e.target.value)}/></label>
        <button type="button" className={button} onClick={()=>transfer(true)} >Transfer calibrated pipe run</button>
        <button type="button" className={button} onClick={()=>transfer(true,true)}>Transfer &amp; view pipe in 3D</button>
      </>}
      <span>Explicit snapshot; repeat transfer to update the same path. MTO uses the existing engineering store.</span>
    </div>}
    {notice&&<div role="status">{notice}</div>}
  </details>;
}
