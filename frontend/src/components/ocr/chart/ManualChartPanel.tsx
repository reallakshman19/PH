import React from 'react';
import type { OcrRegion } from '@/core/ocr/ocrRegionModel';
import { resolveOcrRegionPageInput } from '@/core/ocr/ocrRegionRasterBridge';
import { chartCsv, formatValue, recoverPoint, sampleValues, type ChartDraft, type Point, type Scale } from '@/core/chart/manualChart';

import { curveSvg, intersectCurve, intervalValues, projection, type VectorCurve } from '@/core/chart/vectorChart';
import { loadChartCurves } from '@/core/chart/pdfChartSource';
import type { RasterizedPdfPage } from '@/core/ocr/pdfPageRasterizer';

import { chartPixels, runRasterChart } from '@/core/chart/rasterChartClient';
import { autoChartAxes } from '@/core/chart/chartLabelSource';
import { pickRgb, type Plot } from '@/core/chart/rasterChart';

import { fuseCandidates, associateLegends } from '@/core/chart/curveFusion';
import type { Label } from '@/core/chart/autoCalibration';

type Props = { region: OcrRegion; pdfBytes: Uint8Array; draft: ChartDraft; onChange: React.Dispatch<React.SetStateAction<ChartDraft>> };
type Pick = 'x0' | 'x1' | 'y0' | 'y1' | 'point' | 'color';
function download(name: string, content: string, type: string) {
  const url=URL.createObjectURL(new Blob([content],{type}));
  const a=document.createElement('a'); a.href=url; a.download=name; document.body.append(a); a.click(); a.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export default function ManualChartPanel({region,pdfBytes,draft,onChange}: Props) {
  const [image,setImage]=React.useState('');
  const [message,setMessage]=React.useState('');
  const [pick,setPick]=React.useState<Pick>('x0');
  const [series,setSeries]=React.useState('Series 1');
  const [zoom,setZoom]=React.useState(100);
  const [selected,setSelected]=React.useState<number|null>(null);
  const [retry,setRetry]=React.useState(0);
  const [crop,setCrop]=React.useState<RasterizedPdfPage|null>(null);
  const [curves,setCurves]=React.useState<VectorCurve[]>([]);
  const [curveId,setCurveId]=React.useState('');
  const [vectorMessage,setVectorMessage]=React.useState('');
  const [loadVectors,setLoadVectors]=React.useState(0);
  const [axis,setQueryAxis]=React.useState<'x'|'y'>('x');
  const [start,setStart]=React.useState('0');
  const [end,setEnd]=React.useState('100');
  const [step,setStep]=React.useState('10');
  const [queryMode,setQueryMode]=React.useState<'single'|'interval'>('interval');
  const [rasterCurves,setRasterCurves]=React.useState<VectorCurve[]>([]);
  const [plot,setPlot]=React.useState<Plot|null>(null);
  const [autoMessage,setAutoMessage]=React.useState('');
  const job=React.useRef<AbortController|null>(null);
  React.useEffect(()=>{return()=>job.current?.abort();},[crop,pdfBytes]);
  const [bridgeGaps,setBridgeGaps]=React.useState(false);
  const [labels,setLabels]=React.useState<Label[]>([]);
  const [legendNames,setLegendNames]=React.useState<Record<string,string>>({});
  const candidates=React.useMemo(()=>fuseCandidates(curves,rasterCurves).map(c=>({...c,name:legendNames[c.id]??c.name})),[curves,rasterCurves,legendNames]);
  const chosen=candidates.find(c=>c.id===curveId);
  async function automatic(mode:'axes'|'raster'|'hybrid'|'legend',point?:Point){
    if(!crop){setAutoMessage('Render the chart crop first.');return;}
    job.current?.abort();
    const controller=new AbortController();job.current=controller;
    setAutoMessage(mode==='axes'||mode==='legend'?'Detecting axes and reading labels…':'Tracing chart strokes…');
    try{
      const pixels=await chartPixels(crop);
      controller.signal.throwIfAborted();
      const selectedColor=point?pickRgb(pixels,point):undefined;
      const result=await runRasterChart(pixels,controller.signal,plot??undefined,selectedColor,mode==='axes'||mode==='legend',bridgeGaps);
      controller.signal.throwIfAborted();
      setPlot(result.plot);
      if(mode==='hybrid'){
        const native=await loadChartCurves(pdfBytes,crop,controller.signal).catch(()=>[]);
        controller.signal.throwIfAborted();
        setCurves(native);setRasterCurves(result.curves);setCurveId(native[0]?.id??result.curves[0]?.id??'');
        setAutoMessage(native.length+' vector and '+result.curves.length+' raster candidates; likely duplicates labelled.');return;
      }
      if(mode==='raster'){
        setRasterCurves(prev=>point?[...prev.filter(c=>!result.curves.some(v=>v.id===c.id)),...result.curves]:result.curves);
        if(result.curves.length)setCurveId(result.curves[0].id);
        setAutoMessage(result.curves.length+' raster curve candidates. Select a path and sample values.');return;
      }
      if(mode==='legend'&&labels.length&&result.plot){
        const named=associateLegends(candidates,labels,pixels,result.plot);
        setLegendNames(Object.fromEntries(named.flatMap(c=>c.name?[[c.id,c.name]]:[])));
        setAutoMessage('Legend suggestions applied where a distinct colour swatch was found.');return;
      }
      if(!result.plot){setAutoMessage('Plot axes not detected. Manual anchors remain available.');return;}
      const fit=await autoChartAxes(pdfBytes,crop,region,result.plot,controller.signal);
      controller.signal.throwIfAborted();
      setLabels(fit.labels);
      if(mode==='legend'){
        const named=associateLegends(candidates,fit.labels,pixels,result.plot);
        setLegendNames(Object.fromEntries(named.flatMap(c=>c.name?[[c.id,c.name]]:[])));
        setAutoMessage('Legend suggestions applied. Rename any series manually.');return;
      }
      onChange(prev=>({...prev,x:fit.x?{...fit.x.axis,label:prev.x.label}:prev.x,y:fit.y?{...fit.y.axis,label:prev.y.label}:prev.y}));
      setAutoMessage('Detected '+(fit.x?.count??0)+' X ticks and '+(fit.y?.count??0)+' Y ticks. '+(fit.x?.ambiguous||fit.y?.ambiguous?'Two ticks cannot distinguish linear/log scales; check the scale. ':'')+'Edit any anchor if needed.');
    }catch(error){if(!controller.signal.aborted)setAutoMessage(error instanceof Error?error.message:String(error));}
  }
  React.useEffect(()=>{
    if(!crop||!loadVectors)return;
    const controller=new AbortController();
    void loadChartCurves(pdfBytes,crop,controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      setCurves(result);setVectorMessage(result.length?result.length+' native path candidates. Select the curve on the source overlay.':'No stroked vector paths found. Manual digitization remains available.');
    }).catch((error:unknown)=>{if(!controller.signal.aborted)setVectorMessage(error instanceof Error?error.message:String(error));});
    return()=>controller.abort();
  },[crop,pdfBytes,loadVectors]);
  function generate(){
    if(!chosen){setVectorMessage('Select a curve first.');return;}
    if(!start.trim()||(queryMode==='interval'&&(!end.trim()||!step.trim()))){setVectorMessage('Enter sampling values.');return;}
    const values=queryMode==='single'?[Number(start)]:intervalValues(Number(start),Number(end),Number(step));
    if(!values||!values.every(Number.isFinite)){setVectorMessage('Use finite values and a positive step (up to 5,000 samples per batch).');return;}
    if(!projection(draft,axis,values[0])){setVectorMessage('Enter the four axis anchors and valid scale values before calculating. Manual points and exports remain available.');return;}
    const name=series.trim()||chosen.name||'Series 1';
    const hits=values.flatMap(v=>intersectCurve(chosen,draft,axis,v));
    if(!hits.length){setVectorMessage('No intersections within the selected crop. Existing data retained.');return;}
    onChange(prev=>{const first=prev.samples.reduce((max,s)=>Math.max(max,s.id),0)+1;return {...prev,samples:[...prev.samples,...hits.map((h,i)=>({id:first+i,point:h.point,series:name,method:h.estimated?'interpolated' as const:chosen.id.startsWith('raster-')?'raster' as const:'vector' as const,curveId:chosen.id}))]};});
    setVectorMessage(hits.length+' intersections added. '+(hits.some(h=>h.coincident)?'Coincident segments represented by endpoints; intermediate solutions also exist. ':'')+'Resample after changing calibration to use new interval positions.');
  }
  React.useEffect(()=>{
    const controller=new AbortController();
    let url='';
    // Start on the next microtask so effect setup does not synchronously render.
    void Promise.resolve().then(()=>{
      controller.signal.throwIfAborted();
      setImage('');setCrop(null);setCurves([]);setRasterCurves([]);setCurveId('');setPlot(null);setLabels([]);setLegendNames({});setMessage('Rendering chart region…');
      return resolveOcrRegionPageInput({region,pdfBytes,mimeType:'image/png',preprocessing:{mode:'none'},suppressAnnotations:true,maxCanvasPixels:8_000_000,signal:controller.signal});
    }).then(result=>{
        if(controller.signal.aborted)return;
        const bytes=result.rasterizedPage?.imageBytes;
        if(!bytes?.length)throw new Error('No rendered pixels returned.');
        url=URL.createObjectURL(new Blob([Uint8Array.from(bytes)],{type:'image/png'}));
        setImage(url);setCrop(result.rasterizedPage);setMessage('');
      }).catch((error:unknown)=>{if(!controller.signal.aborted)setMessage(error instanceof Error?error.message:String(error));});
    return()=>{controller.abort();if(url)URL.revokeObjectURL(url);};
  },[region,pdfBytes,retry]);
  function clickPoint(event: React.MouseEvent<SVGSVGElement>) {
    const box=event.currentTarget.getBoundingClientRect();
    if(!box.width||!box.height)return;
    const p:Point={x:(event.clientX-box.left)/box.width,y:(event.clientY-box.top)/box.height};
    if(pick==='color'){void automatic('raster',p);setPick('point');return;}
    if(pick==='point'){
      onChange(prev=>({...prev,samples:[...prev.samples,{id:Math.max(0,...prev.samples.map(s=>s.id))+1,point:p,series:series.trim()||'Series 1'}]}));
      return;
    }
    const axis=pick[0] as 'x'|'y', index=pick[1]==='0'?0:1;
    onChange(prev=>{const anchors:[typeof prev.x.anchors[0],typeof prev.x.anchors[1]]=[...prev[axis].anchors];anchors[index]={point:p,value:anchors[index]?.value??''};return {...prev,[axis]:{...prev[axis],anchors}};});
    setPick(({x0:'x1',x1:'y0',y0:'y1',y1:'point'} as const)[pick]);
  }
  function setAxis(axis:'x'|'y',patch:{label?:string;scale?:Scale}){onChange(prev=>({...prev,[axis]:{...prev[axis],...patch}}));}
  function setAnchorValue(axis:'x'|'y',index:0|1,value:string){onChange(prev=>{const anchors:[typeof prev.x.anchors[0],typeof prev.x.anchors[1]]=[...prev[axis].anchors];const a=anchors[index];if(!a)return prev;anchors[index]={...a,value};return {...prev,[axis]:{...prev[axis],anchors}};});}
  const test=recoverPoint(draft,{x:.5,y:.5});
  return <section className="space-y-3 rounded border border-slate-300 p-3 dark:border-slate-700" data-testid="chart-to-table-workspace">
    <header className="flex flex-wrap items-center justify-between gap-2"><strong>Chart to Table</strong><span className="text-xs">Page {region.pageIndex+1} · Manual / vector digitization</span></header>
    <p className="text-xs">Pick two known positions on each axis, enter their printed values, then click data points on the chart. Correct values directly in the table.</p>
    <div className="grid gap-2 sm:grid-cols-2">
      {(['x','y'] as const).map(axis=><fieldset key={axis} className="space-y-1 rounded border p-2"><legend>{axis.toUpperCase()} axis</legend>
        <label className="block text-xs">Column name <input className="w-full rounded border bg-transparent p-1" value={draft[axis].label} onChange={e=>setAxis(axis,{label:e.target.value})}/></label>
        <label className="block text-xs">Scale <select className="w-full rounded border bg-transparent p-1" value={draft[axis].scale} onChange={e=>setAxis(axis,{scale:e.target.value as Scale})}><option value="linear">Linear</option><option value="log">Logarithmic</option></select></label>
        {([0,1] as const).map(i=><div key={i} className="flex items-center gap-1"><button type="button" className={'rounded border p-1 text-xs '+(pick===axis+i?'bg-blue-600 text-white':'')} onClick={()=>setPick((axis+i) as Pick)}>Pick {axis.toUpperCase()}{i+1}</button><input aria-label={axis.toUpperCase()+' anchor '+(i+1)+' value'} className="min-w-0 flex-1 rounded border bg-transparent p-1" disabled={!draft[axis].anchors[i]} placeholder="Value" value={draft[axis].anchors[i]?.value??''} onChange={e=>setAnchorValue(axis,i,e.target.value)}/></div>)}
      </fieldset>)}
    </div>
    <div className="flex flex-wrap items-center gap-2 text-xs"><button type="button" className={'rounded border p-1 '+(pick==='point'?'bg-blue-600 text-white':'')} onClick={()=>setPick('point')}>Add data points</button><label>Series <input className="rounded border bg-transparent p-1" value={series} onChange={e=>setSeries(e.target.value)}/></label><label>Zoom <select value={zoom} onChange={e=>setZoom(Number(e.target.value))}><option value={100}>100%</option><option value={150}>150%</option><option value={200}>200%</option><option value={300}>300%</option></select></label></div>
    <fieldset className="space-y-2 rounded border p-2 text-xs"><legend>Automatic extraction</legend>
      <div className="flex flex-wrap gap-2"><button type="button" className="rounded border p-1" onClick={()=>void automatic('axes')}>Auto calibrate</button><button type="button" className="rounded border p-1" onClick={()=>void automatic('raster')}>Trace raster curves</button><button type="button" className="rounded border p-1" onClick={()=>void automatic('hybrid')}>Find vector + raster</button><button type="button" className="rounded border p-1" onClick={()=>void automatic('legend')}>Read legend</button><label><input type="checkbox" checked={bridgeGaps} onChange={e=>setBridgeGaps(e.target.checked)}/> Interpolate short gaps</label><button type="button" className="rounded border p-1" onClick={()=>setPick('color')}>Pick curve colour</button><button type="button" className="rounded border p-1" onClick={()=>{job.current?.abort();setAutoMessage('Cancelled. Existing data retained.');}}>Cancel</button></div>
      {pick==='color'&&<p>Click the centre of the intended curve on the crop.</p>}
      {autoMessage&&<p role="status">{autoMessage}</p>}
    </fieldset>
    <fieldset className="space-y-2 rounded border p-2 text-xs"><legend>Curve selection and sampling</legend>
      <button type="button" className="rounded border p-1" onClick={()=>{setVectorMessage('Reading native PDF paths…');setCurves([]);setCurveId('');setLoadVectors(n=>n+1);}}>Find native curves</button>
      {candidates.length>0&&<label className="block">Select curve <select className="w-full rounded border bg-transparent p-1" value={curveId} onChange={e=>{setCurveId(e.target.value);const c=candidates.find(v=>v.id===e.target.value);if(c?.name)setSeries(c.name);}}><option value="">Choose path</option>{candidates.map((c,i)=><option value={c.id} key={c.id}>{c.id.startsWith('raster-')?'Raster':'Vector'} {i+1} · {c.name??c.color} · {c.segments.length} segments{c.duplicateOf?' · likely duplicate':''}</option>)}</select></label>}
      {chosen&&<div className="space-y-2"><div className="flex flex-wrap gap-2"><label>Query <select value={axis} onChange={e=>setQueryAxis(e.target.value as 'x'|'y')}><option value="x">X → Y</option><option value="y">Y → X</option></select></label><label>Mode <select value={queryMode} onChange={e=>setQueryMode(e.target.value as 'single'|'interval')}><option value="interval">Interval</option><option value="single">Single value</option></select></label></div>
      <div className="flex flex-wrap gap-2"><label>{queryMode==='single'?'Value':'Start'} <input className="w-20 rounded border bg-transparent" value={start} onChange={e=>setStart(e.target.value)}/></label>{queryMode==='interval'&&<><label>End <input className="w-20 rounded border bg-transparent" value={end} onChange={e=>setEnd(e.target.value)}/></label><label>Step <input className="w-20 rounded border bg-transparent" value={step} onChange={e=>setStep(e.target.value)}/></label></>}<button type="button" className="rounded border p-1" onClick={generate}>Add intersections to table</button></div></div>}
      {vectorMessage&&<p role="status">{vectorMessage}</p>}
      <p className="text-slate-500">Raw stroked paths are candidates; complex clipping, hidden layers and occlusion may differ from the rendered image. Check the overlay and choose the intended path. Filled-only curves can be traced manually.</p>
    </fieldset>
    {message&&<div role="status" className="text-xs">{message} <button type="button" className="underline" onClick={()=>setRetry(v=>v+1)}>Retry</button></div>}
    {image&&<div className="max-h-[65vh] overflow-auto rounded border"><div className="relative" style={{width:zoom+'%'}}><img src={image} alt="Original chart crop" className="block w-full select-none" draggable={false}/><svg className="absolute inset-0 h-full w-full cursor-crosshair" viewBox="0 0 1000 1000" preserveAspectRatio="none" onClick={clickPoint} aria-label="Chart point selection">
      {chosen&&<path d={curveSvg(chosen)} fill="none" stroke="#f97316" strokeWidth="2.5" vectorEffect="non-scaling-stroke" pointerEvents="none"/>}
      {(['x','y'] as const).flatMap(axis=>draft[axis].anchors.map((a,i)=>a&&<g key={axis+i}><circle cx={a.point.x*1000} cy={a.point.y*1000} r="7" fill="#2563eb" stroke="white" vectorEffect="non-scaling-stroke"/><text x={a.point.x*1000+10} y={a.point.y*1000-10} fontSize="24" fill="#2563eb" stroke="white" strokeWidth=".5">{axis.toUpperCase()}{i+1}</text></g>))}
      {draft.samples.map(s=><circle key={s.id} cx={s.point.x*1000} cy={s.point.y*1000} r={s.id===selected?12:6} fill={s.id===selected?'#f97316':'#16a34a'} stroke="white" vectorEffect="non-scaling-stroke"/>)}
    </svg></div></div>}
    {(test.x===null||test.y===null)&&<p className="text-xs text-amber-700 dark:text-amber-300">Some axis values are unavailable. You can still collect points, edit values and export partial data.</p>}
    <div className="max-h-72 overflow-auto"><table className="w-full text-xs"><thead><tr><th>Point</th><th>Series</th><th>{draft.x.label||'X'}</th><th>{draft.y.label||'Y'}</th><th>Action</th></tr></thead><tbody>
      {draft.samples.map(s=>{const v=sampleValues(draft,s);return <tr key={s.id} className={selected===s.id?'bg-blue-100 dark:bg-blue-950':''}><td><button type="button" onClick={()=>setSelected(s.id)} className="underline">{s.id}</button></td><td><input aria-label={'Series for point '+s.id} className="w-full rounded border bg-transparent p-1" value={s.series} onChange={e=>onChange(prev=>({...prev,samples:prev.samples.map(row=>row.id===s.id?{...row,series:e.target.value}:row)}))}/>{s.method==='interpolated'&&<span className="text-xs">Estimated gap</span>}</td>{(['x','y'] as const).map(axis=><td key={axis}><input aria-label={axis.toUpperCase()+' value for point '+s.id} className="w-full min-w-16 rounded border bg-transparent p-1" value={(axis==='x'?s.overrideX:s.overrideY)??formatValue(v[axis])} onFocus={()=>setSelected(s.id)} onChange={e=>{const k=axis==='x'?'overrideX':'overrideY';onChange(prev=>({...prev,samples:prev.samples.map(row=>row.id===s.id?{...row,[k]:e.target.value}:row)}));}}/></td>)}<td><button type="button" className="underline" onClick={()=>onChange(prev=>({...prev,samples:prev.samples.map(row=>{if(row.id!==s.id)return row;const copy={...row};delete copy.overrideX;delete copy.overrideY;return copy;})}))}>Reset values</button> <button type="button" className="underline" onClick={()=>onChange(prev=>({...prev,samples:prev.samples.filter(row=>row.id!==s.id)}))}>Remove</button></td></tr>;})}
    </tbody></table></div>
    <div className="flex flex-wrap gap-2 text-xs"><span>{draft.samples.length} points</span><button type="button" className="rounded border p-1" onClick={()=>{void navigator.clipboard.writeText(chartCsv(draft)).then(()=>setMessage('CSV copied.'),()=>setMessage('Clipboard unavailable; download CSV instead.'));}}>Copy CSV</button><button type="button" className="rounded border p-1" onClick={()=>download('chart-page-'+(region.pageIndex+1)+'.csv',chartCsv(draft),'text/csv;charset=utf-8')}>CSV</button><button type="button" className="rounded border p-1" onClick={()=>download('chart-page-'+(region.pageIndex+1)+'.json',JSON.stringify({version:1,region:{id:region.id,pageIndex:region.pageIndex,bbox:region.bbox,documentFingerprint:region.documentFingerprint},draft},null,2),'application/json')}>Save chart JSON</button></div>
  </section>;
}
