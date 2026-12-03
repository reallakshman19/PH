import { useMemo, useState } from 'react';
import { SourceCadPreview } from '@/components/cad/SourceCadPreview';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';
import { buildGuidedNtsPreview } from '@/core/engineering-workspace/guidedPipePreview';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { DEFAULT_NTS_JOIN_MM, joinKey, validNtsLimit } from '@/core/pipe-join/ntsJoin';

export function GuidedNtsPreview({region,preview,onBack}:{
  region:SourceRegion;preview:SourceScenePreview;onBack:()=>void;
}) {
  const [tolerance,setTolerance]=useState(String(DEFAULT_NTS_JOIN_MM));
  const [limit,setLimit]=useState(DEFAULT_NTS_JOIN_MM);
  const result=useMemo(()=>{
    try { return {data:buildGuidedNtsPreview(region,preview.scene,limit)}; }
    catch(reason) { return {error:reason instanceof Error ? reason.message : 'NTS preview unavailable.'}; }
  },[limit,preview,region]);
  const {data,error}=result;
  const index=useMemo(()=>new Map(data?.scene.paths.map((path,i)=>[path.id,i+1])),[data]);
  return <section aria-label="Guided NTS pipe preview" className="flex min-h-0 flex-1 flex-col overflow-hidden">
    <div className="max-h-[50%] shrink-0 space-y-2 overflow-auto border-b p-2 text-xs">
      <button type="button" className="rounded border px-2 py-1" onClick={onBack}>Back to Source Regions</button>
      <h3 className="font-semibold">NTS sheet preview: {region.name}</h3>
      <p>Straight centerline candidates only. Gaps are in sheet millimetres, not pipe dimensions. Default tolerance is 6 mm. No joins are applied and no XYZ is inferred.</p>
      <form className="flex flex-wrap items-center gap-2" onSubmit={event=>{event.preventDefault();setLimit(Number(tolerance));}}>
        <label>Sheet tolerance (mm) <input type="number" step="any" required value={tolerance}
          onChange={event=>setTolerance(event.target.value)} className="w-20 rounded border px-2 py-1 dark:bg-slate-900" /></label>
        <button className="rounded border px-2 py-1" type="submit" disabled={!validNtsLimit(Number(tolerance))}>Recheck gaps</button>
      </form>
      {error&&<p role="alert">{error}</p>}
      {data&&<>
        <p role="status">{data.scene.paths.length} straight strokes; {data.unsupported} unsupported paths withheld.
          {data.comparisonLimited ? ' The comparison reached its budget. Mark a smaller region.' : ` ${data.candidates.length} gap proposal${data.candidates.length===1?'':'s'} for review at ${limit} sheet mm.`}</p>
        {preview.scene.clipOps>0&&<p>PDF clipping is reference-only. Compare candidates to the source drawing.</p>}
        {data.candidates.length>0&&<details>
          <summary>Review gaps ({data.candidates.length})</summary>
          <ul className="space-y-1">{data.candidates.map(item=><li key={joinKey(item)}>
            Strokes {index.get(item.a.annotationId)} and {index.get(item.b.annotationId)}: {item.gapMm.toFixed(2)} sheet mm ({item.reason})
          </li>)}</ul>
        </details>}
      </>}
    </div>
    {data&&<SourceCadPreview preview={{...preview,scene:data.scene}} readOnly />}
  </section>;
}
