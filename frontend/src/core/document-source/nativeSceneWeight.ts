import type { SourceScene } from '../cad-geometry/sourceScene';
import type { CadPathSubpath } from '../cad-geometry/types';
import type { NativeEvidenceWeight } from './nativeEvidenceCache';

/** Estimate retained path payload without serializing it or copying buffers.
 * Charge shared clip arrays/subpaths once per page scene. This is a
 * conservative logical payload measure; browser heap overhead is separate. */
export function nativeSceneWeight(scene:SourceScene):NativeEvidenceWeight {
  let items=0,chars=0,estimatedBytes=0;
  const seen=new Set<object>();
  const subpath=(sub:CadPathSubpath)=>{
    if(seen.has(sub))return;seen.add(sub);
    items+=sub.points.length+sub.operations.length;
    estimatedBytes+=64+sub.points.length*40+sub.operations.length*96;
  };
  for(const path of scene.paths){
    items++;chars+=path.id.length+(path.layerName?.length??0)+(path.strokeColor?.length??0)+(path.fillColor?.length??0);
    estimatedBytes+=256+(path.dashArray?.length??0)*8;
    for(const sub of path.subpaths)subpath(sub);
    for(const clip of path.clips??[]){
      if(seen.has(clip))continue;seen.add(clip);estimatedBytes+=64;items++;
      for(const sub of clip.subpaths)subpath(sub);
    }
  }
  return {items,chars,estimatedBytes:estimatedBytes+chars*2+(scene.spatialIndex?.nodes.byteLength??0)+(scene.spatialIndex?.order.byteLength??0)};
}
