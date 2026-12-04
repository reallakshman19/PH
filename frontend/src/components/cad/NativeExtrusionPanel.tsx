import {useMemo} from 'react';
import type {NativePathEntity} from '@/core/engineering-canvas/pathScene';
import type {SceneRect} from '@/core/cad-geometry/sourceScene';
import {nativeExtrusionProfile,PROFILE_CHORD_ERROR_PT} from '@/core/engineering-canvas/nativeExtrusion';
import {Cad3DViewportDock} from './Cad3DViewportDock';
import {Cad3DInspectorSection} from '../inspector/Cad3DInspectorSection';

export default function NativeExtrusionPanel({entity,region,onClose}:{
  entity:NativePathEntity;region:SceneRect;onClose:()=>void;
}){
  const result=useMemo(()=>{
    try{return {profile:nativeExtrusionProfile(entity,region)};}
    catch(e){return {error:e instanceof Error?e.message:'Cannot extrude this profile.'};}
  },[entity,region]);
  return <section className="absolute inset-0 z-20 flex min-h-0 flex-col overflow-auto bg-white p-2 text-xs dark:bg-slate-900" aria-label="Native CAD extrusion">
    <header className="flex flex-wrap items-center gap-2 border-b pb-2">
      <button type="button" className="rounded border px-2 py-1" onClick={onClose}>← Back to 2D drawing</button>
      <strong>Native CAD extrusion</strong>
      <span>Sheet-space model: depth in points. No physical height inferred.</span>
    </header>
    {result.error&&<p role="alert" className="p-2">{result.error}</p>}
    {result.profile&&<>
      <p className="py-2">Profile: {entity.shape.id}{result.profile.approximate?' · Curve tessellated to '+PROFILE_CHORD_ERROR_PT+' pt chord tolerance.':' · Closed polygon.'} OBJ/glTF coordinates use sheet-point units, not a calibrated plant model.</p>
      <div className="flex flex-wrap items-start gap-3">
        <Cad3DInspectorSection className="w-full sm:max-w-xs" nativeProfile={result.profile.loop} onCloseNative={onClose}/>
        <Cad3DViewportDock className="!static max-w-full" nativeProfile={result.profile.loop} onCloseNative={onClose}/>
      </div>
    </>}
  </section>;
}
