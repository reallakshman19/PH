import React from 'react';
import type { OcrRegion } from '@/core/ocr/ocrRegionModel';
import { resolveOcrRegionPageInput } from '@/core/ocr/ocrRegionRasterBridge';
import { chartCsv, formatValue, recoverPoint, sampleValues, type Axis, type ChartDraft, type ChartExtraction, type Point, type Scale } from '@/core/chart/manualChart';

import { curveSvg, intersectCurve, intervalValues, projection, type VectorCurve } from '@/core/chart/vectorChart';
import { loadChartCurves } from '@/core/chart/pdfChartSource';
import type { RasterizedPdfPage } from '@/core/ocr/pdfPageRasterizer';

import { chartPixels, runRasterChart } from '@/core/chart/rasterChartClient';
import { autoChartAxes } from '@/core/chart/chartLabelSource';
import { pickRgb } from '@/core/chart/rasterChart';

import { fuseCandidates, associateLegends } from '@/core/chart/curveFusion';
import type { Label } from '@/core/chart/autoCalibration';

import { appendPastedRows,bulkRows,nearestCurve } from '@/core/chart/chartEditing';
import { categoryForMark } from '@/core/chart/chartCategories';
import { runFilled } from '@/core/chart/filledChartClient';
import { runDiscrete } from '@/core/chart/discreteChartClient';

import { readChartJson,detachChartLocations } from '@/core/chart/chartCodec';
import { batchSamples,wideBatchCsv } from '@/core/chart/chartBatch';
import { exportChartWriterReport } from '@/core/chart/chartWriterReport';
import { chartWriterTable,chartXlsx } from '@/core/chart/chartExports';
import { createReviewedOcrTableWriterElement } from '@/core/ocr/ocrWriterInsertion';
import type { WriterElementV2 } from '@/core/writer-v2/types';

const EMPTY_CURVES:VectorCurve[]=[];
const EMPTY_LABELS:Label[]=[];
const EMPTY_NAMES:Record<string,string>={};
type Props = { region: OcrRegion; pdfBytes: Uint8Array; draft: ChartDraft; onChange: React.Dispatch<React.SetStateAction<ChartDraft>>; canUndo:boolean; canRedo:boolean; onUndo:()=>void; onRedo:()=>void; onInsertWriter?:(element:WriterElementV2)=>void|Promise<void>; onQueueWriter?:(element:WriterElementV2)=>void };
type Pick = 'x0' | 'x1' | 'y0' | 'y1' | 'point' | 'color' | 'curve' | 'r0' | 'r1' | 'baseline' | 'pie-center' | 'pie-edge';
function download(name: string, content: string|Blob, type: string) {
  const url=URL.createObjectURL(content instanceof Blob?content:new Blob([content],{type}));
  const a=document.createElement('a'); a.href=url; a.download=name; document.body.append(a); a.click(); a.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export default function ManualChartPanel({region,pdfBytes,draft,onChange,canUndo,canRedo,onUndo,onRedo,onInsertWriter,onQueueWriter}: Props) {
  const regionRef=React.useRef(region);
  const changeRef=React.useRef(onChange);
  React.useEffect(()=>{changeRef.current=onChange;},[onChange]);
  React.useEffect(()=>{regionRef.current=region;},[region]);
  const regionSourceKey=JSON.stringify([region.id,region.documentFingerprint,region.pageId,region.pageIndex,region.bbox,region.geometryProvenance]);
  const [image,setImage]=React.useState('');
  const [message,setMessage]=React.useState('');
  const [pick,setPick]=React.useState<Pick>('x0');
  const [series,setSeries]=React.useState('Series 1');
  const [zoom,setZoom]=React.useState(100);
  const [selected,setSelected]=React.useState<number|null>(null);
  const [marked,setMarked]=React.useState<number[]>([]);
  const [paste,setPaste]=React.useState('');
  const [rowPage,setRowPage]=React.useState(0);
  const [activeY,setActiveY]=React.useState<'left'|'right'>('left');
  const [pieCenter,setPieCenter]=React.useState<Point|null>(null);
  const [baseline,setBaseline]=React.useState<number|undefined>();
  const rightAxis:Axis=draft.yRight??{label:'Y right',scale:'linear',anchors:[null,null]};
  const calibrated=activeY==='right'?{...draft,y:rightAxis}:draft;
  const [retry,setRetry]=React.useState(0);
  const [crop,setCrop]=React.useState<RasterizedPdfPage|null>(null);
  const curves=draft.extraction?.vectors??EMPTY_CURVES;
  const [curveId,setCurveId]=React.useState('');
  const [batchIds,setBatchIds]=React.useState<string[]>([]);
  const [vectorMessage,setVectorMessage]=React.useState('');
  const [loadVectors,setLoadVectors]=React.useState(0);
  const [axis,setQueryAxis]=React.useState<'x'|'y'>('x');
  const [start,setStart]=React.useState('0');
  const [end,setEnd]=React.useState('100');
  const [step,setStep]=React.useState('10');
  const [queryMode,setQueryMode]=React.useState<'single'|'interval'>('interval');
  const rasterCurves=draft.extraction?.rasters??EMPTY_CURVES;
  const plot=draft.extraction?.plot??null;
  const [autoMessage,setAutoMessage]=React.useState('');
  const job=React.useRef<AbortController|null>(null);
  React.useEffect(()=>{return()=>job.current?.abort();},[crop,pdfBytes]);
  const bridgeGaps=draft.extraction?.bridgeGaps??false;
  const labels=draft.extraction?.labels??EMPTY_LABELS;
  const legendNames=draft.extraction?.names??EMPTY_NAMES;
  function updateExtraction(patch:ChartExtraction){onChange(prev=>({...prev,extraction:{...prev.extraction,...patch}}));}
  const candidates=React.useMemo<VectorCurve[]>(()=>fuseCandidates(curves,rasterCurves).map(c=>({...c,name:legendNames[c.id]??c.name})),[curves,rasterCurves,legendNames]);
  const chosen=candidates.find(c=>c.id===curveId);
  async function filled(kind:'area'|'pie',edge?:Point){
    if(!crop){setAutoMessage('Render the crop first.');return;}
    if(kind==='pie'&&(!pieCenter||!edge))return;
    job.current?.abort();const controller=new AbortController();job.current=controller;
    setAutoMessage('Reading '+kind+' chart…');
    try{
      const pixels=await chartPixels(crop);controller.signal.throwIfAborted();
      const result=await runFilled(pixels,kind,controller.signal,{plot:plot??undefined,baseline,center:pieCenter??undefined,edge});
      controller.signal.throwIfAborted();
      if(kind==='area'){
        const curves=result.curves??[];
        onChange(prev=>({...prev,extraction:{...prev.extraction,rasters:[...(prev.extraction?.rasters??[]).filter(c=>!curves.some(v=>v.id===c.id)),...curves]}}));
        if(curves.length)setCurveId(curves[0].id);
        setAutoMessage(curves.length+' filled area boundary candidates; select and sample as curves.');return;
      }
      const slices=result.slices??[];
      if(!slices.length){setAutoMessage('No distinguishable pie sectors found. Existing data retained.');return;}
      onChange(prev=>{let id=prev.samples.reduce((n,s)=>Math.max(n,s.id),0);return {...prev,samples:[...prev.samples,...slices.map((s,i)=>({id:++id,point:s.point,series:series+' '+(i+1),category:s.color.join(','),method:'raster' as const,pieShare:s.percentage}))]};});
      setAutoMessage('Estimated pie shares added. Unassigned angle: '+(result.unassigned??0).toFixed(1)+'%. Rename sectors in the table.');
    }catch(error){if(!controller.signal.aborted)setAutoMessage(error instanceof Error?error.message:String(error));}
  }
  async function discrete(kind:'scatter'|'bar'|'stacked'){
    if(!crop){setAutoMessage('Render the crop first.');return;}
    job.current?.abort();const controller=new AbortController();job.current=controller;
    setAutoMessage('Detecting '+kind+' marks…');
    try{
      const pixels=await chartPixels(crop);controller.signal.throwIfAborted();
      const result=await runDiscrete(pixels,kind,controller.signal,plot??undefined,undefined,baseline);
      controller.signal.throwIfAborted();
      const count=result.groups.reduce((n,g)=>n+g.marks.length,0);
      if(!count){setAutoMessage('No matching marks. Adjust the crop or collect points manually.');return;}
      onChange(prev=>{let id=prev.samples.reduce((n,s)=>Math.max(n,s.id),0);return {...prev,samples:[...prev.samples,...result.groups.flatMap((g,i)=>g.marks.map(mark=>({id:++id,point:mark.point,series:result.groups.length===1?series:series+' '+(i+1),method:'raster' as const,yAxis:activeY,...(kind!=='scatter'?{category:categoryForMark(mark.point,result.plot,labels)}:{}),...(mark.basePoint?{basePoint:mark.basePoint}:{})}))) ]};});
      setAutoMessage(count+' '+kind+' candidates added. Review or edit values and categories as needed.');
    }catch(error){if(!controller.signal.aborted)setAutoMessage(error instanceof Error?error.message:String(error));}
  }
  async function automatic(mode:'axes'|'raster'|'hybrid'|'legend'|'straight',point?:Point){
    if(!crop){setAutoMessage('Render the chart crop first.');return;}
    job.current?.abort();
    const controller=new AbortController();job.current=controller;
    setAutoMessage(mode==='axes'||mode==='legend'?'Detecting axes and reading labels…':'Tracing chart strokes…');
    try{
      const pixels=await chartPixels(crop);
      controller.signal.throwIfAborted();
      const selectedColor=point?pickRgb(pixels,point):undefined;
      const result=await runRasterChart(pixels,controller.signal,plot??undefined,selectedColor,mode==='axes'||mode==='legend',bridgeGaps,mode==='straight');
      controller.signal.throwIfAborted();
      // Store extracted geometry in the chart draft alongside its calibration.
      if(mode==='hybrid'){
        const native=await loadChartCurves(pdfBytes,crop,controller.signal).catch(()=>[]);
        controller.signal.throwIfAborted();
        updateExtraction({vectors:native,rasters:result.curves,plot:result.plot});setCurveId(native[0]?.id??result.curves[0]?.id??'');
        setAutoMessage(native.length+' vector and '+result.curves.length+' raster candidates; likely duplicates labelled.');return;
      }
      if(mode==='straight'){
        const curves=result.curves;
        onChange(prev=>({...prev,extraction:{...prev.extraction,plot:result.plot,rasters:[...(prev.extraction?.rasters??[]).filter(c=>!c.id.startsWith('raster-straight-')),...curves]}}));
        if(curves.length)setCurveId(curves[0].id);
        setAutoMessage(curves.length+' estimated straight-line candidates. Select a line; use ordinary raster tracing for nonlinear curves.');return;
      }
      if(mode==='raster'){
        onChange(prev=>({...prev,extraction:{...prev.extraction,plot:result.plot,rasters:point?[...(prev.extraction?.rasters??[]).filter(c=>!result.curves.some(v=>v.id===c.id)),...result.curves]:result.curves}}));
        if(result.curves.length)setCurveId(result.curves[0].id);
        setAutoMessage(result.curves.length+' raster curve candidates. Select a path and sample values.');return;
      }
      if(mode==='legend'&&labels.length&&result.plot){
        const named=associateLegends(candidates,labels,pixels,result.plot);
        updateExtraction({names:Object.fromEntries(named.flatMap(c=>c.name?[[c.id,c.name]]:[]))});
        setAutoMessage('Legend suggestions applied where a distinct colour swatch was found.');return;
      }
      if(!result.plot){setAutoMessage('Plot axes not detected. Manual anchors remain available.');return;}
      const fit=await autoChartAxes(pdfBytes,crop,region,result.plot,controller.signal);
      controller.signal.throwIfAborted();
      updateExtraction({labels:fit.labels,plot:result.plot});
      if(mode==='legend'){
        const named=associateLegends(candidates,fit.labels,pixels,result.plot);
        updateExtraction({names:Object.fromEntries(named.flatMap(c=>c.name?[[c.id,c.name]]:[]))});
        setAutoMessage('Legend suggestions applied. Rename any series manually.');return;
      }
      onChange(prev=>({...prev,x:fit.x?{...fit.x.axis,label:prev.x.label,multiplier:fit.x.axis.multiplier??prev.x.multiplier}:prev.x,y:fit.y?{...fit.y.axis,label:prev.y.label,multiplier:fit.y.axis.multiplier??prev.y.multiplier}:prev.y}));
      setAutoMessage('Detected '+(fit.x?.count??0)+' X ticks and '+(fit.y?.count??0)+' Y ticks. '+(fit.x?.ambiguous||fit.y?.ambiguous?'Two ticks cannot distinguish linear/log scales; check the scale. ':'')+(fit.x&&!fit.x.axis.multiplier||fit.y&&!fit.y.axis.multiplier?'No explicit multiplier found for one or more axes; existing multiplier retained. ':'')+'Edit any anchor if needed.');
    }catch(error){if(!controller.signal.aborted)setAutoMessage(error instanceof Error?error.message:String(error));}
  }
  React.useEffect(()=>{
    if(!crop||!loadVectors)return;
    const controller=new AbortController();
    void loadChartCurves(pdfBytes,crop,controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      changeRef.current(prev=>({...prev,extraction:{...prev.extraction,vectors:result}}));setVectorMessage(result.length?result.length+' native path candidates. Select the curve on the source overlay.':'No stroked vector paths found. Manual digitization remains available.');
    }).catch((error:unknown)=>{if(!controller.signal.aborted)setVectorMessage(error instanceof Error?error.message:String(error));});
    return()=>controller.abort();
  },[crop,pdfBytes,loadVectors]);
  function generate(all=false){
    if(!all&&!chosen){setVectorMessage('Select a curve first.');return;}
    if(!start.trim()||(queryMode==='interval'&&(!end.trim()||!step.trim()))){setVectorMessage('Enter sampling values.');return;}
    const values=queryMode==='single'?[Number(start)]:intervalValues(Number(start),Number(end),Number(step));
    if(!values||!values.every(Number.isFinite)){setVectorMessage('Use finite values and a positive step (up to 5,000 samples per batch).');return;}
    if(!projection(calibrated,axis,values[0])){setVectorMessage('Enter the four axis anchors and valid scale values before calculating. Manual points and exports remain available.');return;}
    if(all){
      const selected=candidates.filter(c=>batchIds.includes(c.id));
      if(!selected.length){setVectorMessage('Select curves for batch sampling.');return;}
      const batchId=crypto.randomUUID();
      onChange(prev=>({...prev,samples:[...prev.samples,...batchSamples(prev,selected,axis,values,activeY,batchId)]}));
      setVectorMessage('Batch added for '+selected.length+' curves. Missing intersections are blank. Download wide CSV for one column per curve. Resample if calibration changes.');return;
    }
    if(!chosen)return;
    const name=series.trim()||chosen.name||'Series 1';
    const hits=values.flatMap(v=>intersectCurve(chosen,calibrated,axis,v));
    if(!hits.length){setVectorMessage('No intersections within the selected crop. Existing data retained.');return;}
    onChange(prev=>{const first=prev.samples.reduce((max,s)=>Math.max(max,s.id),0)+1;return {...prev,samples:[...prev.samples,...hits.map((h,i)=>({id:first+i,point:h.point,series:name,method:h.estimated?'interpolated' as const:chosen.id.startsWith('raster-')?'raster' as const:'vector' as const,curveId:chosen.id,yAxis:activeY}))]};});
    setVectorMessage(hits.length+' intersections added. '+(hits.some(h=>h.coincident)?'Coincident segments represented by endpoints; intermediate solutions also exist. ':'')+'Resample after changing calibration to use new interval positions.');
  }
  React.useEffect(()=>{
    const controller=new AbortController();
    let url='';
    // Start on the next microtask so effect setup does not synchronously render.
    void Promise.resolve().then(()=>{
      controller.signal.throwIfAborted();
      setImage('');setCrop(null);setMessage('Rendering chart region…');
      return resolveOcrRegionPageInput({region:regionRef.current,pdfBytes,mimeType:'image/png',preprocessing:{mode:'none'},suppressAnnotations:true,maxCanvasPixels:8_000_000,signal:controller.signal});
    }).then(result=>{
        if(controller.signal.aborted)return;
        const bytes=result.rasterizedPage?.imageBytes;
        if(!bytes?.length)throw new Error('No rendered pixels returned.');
        url=URL.createObjectURL(new Blob([Uint8Array.from(bytes)],{type:'image/png'}));
        setImage(url);setCrop(result.rasterizedPage);setMessage('');
      }).catch((error:unknown)=>{if(!controller.signal.aborted)setMessage(error instanceof Error?error.message:String(error));});
    return()=>{controller.abort();if(url)URL.revokeObjectURL(url);};
  },[regionSourceKey,pdfBytes,retry]);
  async function importChart(file:File){
    try{
      const text=await file.text(),parsed=readChartJson(text);
      if(!parsed){setMessage('Chart JSON could not be read. Existing data retained.');return;}
      const original=JSON.parse(text) as {region?:{id?:string;documentFingerprint?:string;pageIndex?:number;bbox?:unknown}};
      const same=original.region?.id===region.id&&original.region.documentFingerprint===region.documentFingerprint&&original.region.pageIndex===region.pageIndex&&JSON.stringify(original.region.bbox)===JSON.stringify(region.bbox);
      if(!same){
        // Preserve numerical values before detaching mismatched crop locations.
        const detached=detachChartLocations(parsed);
        onChange(detached);setMessage('Imported values from another crop; source markers omitted.');return;
      }
      onChange(parsed);setMessage('Chart restored.');
    }catch(error){setMessage(error instanceof Error?error.message:String(error));}
  }
  async function saveWriterReport(wide=false){
    try{
      const bytes=await exportChartWriterReport(draft,wide);
      download(wide?'chart-wide-report.pdfhub.zip':'chart-report.pdfhub.zip',new Blob([Uint8Array.from(bytes)],{type:'application/zip'}),'application/zip');
      setMessage('Editable Writer report downloaded. Open it using Write → Import editable Writer project or PDF. Tables auto-flow onto new pages.');
    }catch(error){setMessage(error instanceof Error?error.message:String(error));}
  }
  async function insertWriter(wide=false){
    try{
      const element=createReviewedOcrTableWriterElement({documentFingerprint:region.documentFingerprint,region,tableData:chartWriterTable(draft,region.bbox.width,wide)});
      const table={...element,id:'chart-table-'+crypto.randomUUID()};
      if(onInsertWriter){await onInsertWriter(table);setMessage('Editable chart table inserted into Writer.');}
      else if(onQueueWriter){onQueueWriter(table);setMessage('Chart table added to Writer insertion queue.');}
    }catch(error){setMessage(error instanceof Error?error.message:String(error));}
  }
  function clickPoint(event: React.MouseEvent<SVGSVGElement>) {
    const box=event.currentTarget.getBoundingClientRect();
    if(!box.width||!box.height)return;
    const p:Point={x:(event.clientX-box.left)/box.width,y:(event.clientY-box.top)/box.height};
    if(pick==='pie-center'){setPieCenter(p);setPick('pie-edge');return;}
    if(pick==='pie-edge'){void filled('pie',p);setPick('point');return;}
    if(pick==='baseline'){setBaseline(p.y);setPick('point');return;}
    if(pick==='curve'){const c=nearestCurve(candidates,p,box.width,box.height);if(c){setCurveId(c.id);setSeries(c.name??'Series '+(candidates.findIndex(v=>v.id===c.id)+1));setVectorMessage('Selected '+(c.name??c.id));}else setVectorMessage('No curve near that point.');return;}
    if(pick==='color'){void automatic('raster',p);setPick('point');return;}
    if(pick==='point'){
      onChange(prev=>({...prev,samples:[...prev.samples,{id:prev.samples.reduce((max,s)=>Math.max(max,s.id),0)+1,point:p,series:series.trim()||'Series 1',yAxis:activeY}]}));
      return;
    }
    const axis=pick[0]==='r'?'yRight':pick[0] as 'x'|'y', index=pick[1]==='0'?0:1;
    onChange(prev=>{const a=prev[axis]??rightAxis;const anchors:Axis['anchors']=[...a.anchors];anchors[index]={point:p,value:anchors[index]?.value??''};return {...prev,[axis]:{...a,anchors}};});
    setPick(({x0:'x1',x1:'y0',y0:'y1',y1:'point',r0:'r1',r1:'point'} as const)[pick]);
  }
  function setAxis(axis:'x'|'y'|'yRight',patch:{label?:string;scale?:Scale;multiplier?:number}){onChange(prev=>({...prev,[axis]:{...(prev[axis]??rightAxis),...patch}}));}
  function setAnchorValue(axis:'x'|'y'|'yRight',index:0|1,value:string){onChange(prev=>{const current=prev[axis]??rightAxis;const anchors:Axis['anchors']=[...current.anchors];const a=anchors[index];if(!a)return prev;anchors[index]={...a,value};return {...prev,[axis]:{...current,anchors}};});}
  function setAnchorPosition(axis:'x'|'y'|'yRight',index:0|1,coordinate:'x'|'y',value:number){
    if(!Number.isFinite(value)||value<0||value>100)return;
    onChange(prev=>{const current=prev[axis]??rightAxis;const a=current.anchors[index];if(!a)return prev;
      const anchors:Axis['anchors']=[...current.anchors];anchors[index]={...a,point:{...a.point,[coordinate]:value/100}};
      return {...prev,[axis]:{...current,anchors}};
    });
  }
  const test=recoverPoint(calibrated,{x:.5,y:.5});
  const pageCount=Math.max(1,Math.ceil(draft.samples.length/100)),page=Math.min(rowPage,pageCount-1);
  const displayed=draft.samples.slice(page*100,(page+1)*100);
  return <section className="chart-to-table-tools space-y-3 rounded border border-slate-300 p-3 dark:border-slate-700" data-testid="chart-to-table-workspace">
    <header className="flex flex-wrap items-center justify-between gap-2"><strong>Chart to Table</strong><span className="text-xs">Page {region.pageIndex+1} · Manual / vector digitization</span></header>
    <div className="flex flex-wrap gap-2 text-xs"><button type="button" className="rounded border p-1" onClick={onUndo} disabled={!canUndo}>Undo</button><button type="button" className="rounded border p-1" onClick={onRedo} disabled={!canRedo}>Redo</button><label>Active Y axis <select value={activeY} onChange={e=>setActiveY(e.target.value as 'left'|'right')}><option value="left">Left</option><option value="right">Right</option></select></label></div>
    <p className="text-xs">Pick two known positions on each axis, enter their printed values, then click data points on the chart. Correct values directly in the table.</p>
    <div className="grid gap-2 sm:grid-cols-2">
      {(['x','y'] as const).map(axis=><fieldset key={axis} className="space-y-1 rounded border p-2"><legend>{axis.toUpperCase()} axis</legend>
        <label className="block text-xs">Column name <input className="w-full rounded border bg-transparent p-1" value={draft[axis].label} onChange={e=>setAxis(axis,{label:e.target.value})}/></label>
        <label className="block text-xs">Scale <select className="w-full rounded border bg-transparent p-1" value={draft[axis].scale} onChange={e=>setAxis(axis,{scale:e.target.value as Scale})}><option value="linear">Linear</option><option value="log">Logarithmic</option></select></label>
        <label className="block text-xs">Axis multiplier <select aria-label={axis.toUpperCase()+' axis multiplier'} value={draft[axis].multiplier??1} onChange={e=>setAxis(axis,{multiplier:Number(e.target.value)})}>{[...new Set([1,1000,1000000,1000000000,draft[axis].multiplier??1])].map(n=><option key={n} value={n}>× {n}</option>)}</select></label>
        {([0,1] as const).map(i=><div key={i} className="flex items-center gap-1"><button type="button" className={'rounded border p-1 text-xs '+(pick===axis+i?'bg-blue-600 text-white':'')} onClick={()=>setPick((axis+i) as Pick)}>Pick {axis.toUpperCase()}{i+1}</button><input aria-label={axis.toUpperCase()+' anchor '+(i+1)+' value'} className="min-w-0 flex-1 rounded border bg-transparent p-1" disabled={!draft[axis].anchors[i]} placeholder="Value" value={draft[axis].anchors[i]?.value??''} onChange={e=>setAnchorValue(axis,i,e.target.value)}/></div>)}
      </fieldset>)}
    </div>
    <details className="rounded border p-2 text-xs"><summary>Precise anchor positions (%)</summary>
      <p>Coordinates are relative to the source crop: 0% is left/top, 100% is right/bottom. Pick an anchor on the image, then refine its position here.</p>
      {(['x','y',...(draft.yRight?['yRight' as const]:[])] as const).map(axis=>([0,1] as const).map(i=>{
        const anchor=draft[axis]?.anchors[i];
        const name=(axis==='yRight'?'R':axis.toUpperCase())+(i+1);
        return anchor&&<div key={name} className="flex items-center gap-2"><span>{name}</span>{(['x','y'] as const).map(coordinate=><label key={coordinate}>{coordinate.toUpperCase()} <input type="number" min="0" max="100" step="any" aria-label={name+' source '+coordinate+' percent'} className="w-24 rounded border bg-transparent p-1" value={Number((anchor.point[coordinate]*100).toFixed(8))} onChange={e=>setAnchorPosition(axis,i,coordinate,e.target.valueAsNumber)}/></label>)}</div>;
      }))}
    </details>
    {activeY==='right'&&<fieldset className="space-y-1 rounded border p-2"><legend>Right Y axis</legend><label>Multiplier <select aria-label="Right Y axis multiplier" value={rightAxis.multiplier??1} onChange={e=>setAxis('yRight',{multiplier:Number(e.target.value)})}>{[...new Set([1,1000,1000000,rightAxis.multiplier??1])].map(n=><option key={n} value={n}>× {n}</option>)}</select></label><label>Column name <input value={rightAxis.label} className="rounded border bg-transparent" onChange={e=>setAxis('yRight',{label:e.target.value})}/></label><label>Scale <select value={rightAxis.scale} onChange={e=>setAxis('yRight',{scale:e.target.value as Scale})}><option value="linear">Linear</option><option value="log">Logarithmic</option></select></label>{([0,1] as const).map(i=><div key={i} className="flex gap-1"><button type="button" className="rounded border p-1" onClick={()=>setPick(i===0?'r0':'r1')}>Pick R{i+1}</button><input aria-label={'Right axis anchor '+(i+1)} className="min-w-0 flex-1 rounded border bg-transparent p-1" value={rightAxis.anchors[i]?.value??''} onChange={e=>setAnchorValue('yRight',i,e.target.value)}/></div>)}</fieldset>}
    <div className="flex flex-wrap items-center gap-2 text-xs"><button type="button" className={'rounded border p-1 '+(pick==='point'?'bg-blue-600 text-white':'')} onClick={()=>setPick('point')}>Add data points</button><label>Series <input className="rounded border bg-transparent p-1" value={series} onChange={e=>setSeries(e.target.value)}/></label><label>Zoom <select value={zoom} onChange={e=>setZoom(Number(e.target.value))}><option value={100}>100%</option><option value={150}>150%</option><option value={200}>200%</option><option value={300}>300%</option></select></label></div>
    <fieldset className="space-y-2 rounded border p-2 text-xs"><legend>Automatic extraction</legend>
      <div className="flex flex-wrap gap-2"><button type="button" className="rounded border p-1" onClick={()=>void automatic('axes')}>Auto calibrate</button><button type="button" className="rounded border p-1" onClick={()=>void automatic('raster')}>Trace raster curves</button><button type="button" className="rounded border p-1" onClick={()=>void automatic('straight')}>Recover straight lines</button><button type="button" className="rounded border p-1" onClick={()=>void automatic('hybrid')}>Find vector + raster</button><button type="button" className="rounded border p-1" onClick={()=>void automatic('legend')}>Read legend</button><label><input type="checkbox" checked={bridgeGaps} onChange={e=>updateExtraction({bridgeGaps:e.target.checked})}/> Interpolate short gaps</label><button type="button" className="rounded border p-1" onClick={()=>setPick('color')}>Pick curve colour</button><button type="button" className="rounded border p-1" onClick={()=>{job.current?.abort();setAutoMessage('Cancelled. Existing data retained.');}}>Cancel</button></div>
      <div className="flex flex-wrap gap-2"><button type="button" className="rounded border p-1" onClick={()=>void discrete('scatter')}>Detect scatter points</button><button type="button" className="rounded border p-1" onClick={()=>void discrete('bar')}>Detect filled bars</button><button type="button" className="rounded border p-1" onClick={()=>void discrete('stacked')}>Detect stacked segments</button><button type="button" className="rounded border p-1" onClick={()=>void filled('area')}>Detect area boundaries</button><button type="button" className="rounded border p-1" onClick={()=>setPick('pie-center')}>Digitize circular pie</button><button type="button" className="rounded border p-1" onClick={()=>setPick('baseline')}>Pick bar baseline</button><button type="button" className="rounded border p-1" onClick={()=>setBaseline(undefined)}>Use plot bottom</button></div>
      {(pick==='pie-center'||pick==='pie-edge')&&<p>{pick==='pie-center'?'Pick center of the circular pie.':'Pick a point on its outer circle.'}</p>}
      {pick==='baseline'&&<p>Click the bar baseline in the source chart.</p>}
      {pick==='color'&&<p>Click the centre of the intended curve on the crop.</p>}
      {autoMessage&&<p role="status">{autoMessage}</p>}
    </fieldset>
    <fieldset className="space-y-2 rounded border p-2 text-xs"><legend>Curve selection and sampling</legend>
      <button type="button" className="rounded border p-1" onClick={()=>{setVectorMessage('Reading native PDF paths…');setCurveId('');setLoadVectors(n=>n+1);}}>Find native curves</button>
      {candidates.length>0&&<button type="button" className="rounded border p-1" onClick={()=>setPick('curve')}>Pick curve on chart</button>}
      {candidates.length>0&&<label className="block">Select curve <select className="w-full rounded border bg-transparent p-1" value={curveId} onChange={e=>{setCurveId(e.target.value);const c=candidates.find(v=>v.id===e.target.value);if(c?.name)setSeries(c.name);}}><option value="">Choose path</option>{candidates.map((c,i)=><option value={c.id} key={c.id}>{c.id.startsWith('raster-')?'Raster':'Vector'} {i+1} · {c.name??c.color} · {c.segments.length} segments{c.duplicateOf?' · likely duplicate':''}</option>)}</select></label>}
      {chosen&&<button type="button" className="rounded border p-1" onClick={()=>updateExtraction({names:{...legendNames,[chosen.id]:series.trim()||chosen.name||chosen.id}})}>Rename selected curve from Series field</button>}
      {candidates.length>0&&<details><summary>Batch curve selection ({batchIds.length})</summary><button type="button" onClick={()=>setBatchIds(candidates.filter(c=>!c.duplicateOf).map(c=>c.id))}>Select all nonduplicate curves</button> <button type="button" onClick={()=>setBatchIds([])}>Clear</button>{candidates.map(c=><label key={c.id} className="block"><input type="checkbox" checked={batchIds.includes(c.id)} onChange={e=>setBatchIds(prev=>e.target.checked?[...prev,c.id]:prev.filter(id=>id!==c.id))}/> {c.name??c.id}</label>)}</details>}
      {(chosen||batchIds.length>0)&&<div className="space-y-2"><div className="flex flex-wrap gap-2"><label>Query <select value={axis} onChange={e=>setQueryAxis(e.target.value as 'x'|'y')}><option value="x">X → Y</option><option value="y">Y → X</option></select></label><label>Mode <select value={queryMode} onChange={e=>setQueryMode(e.target.value as 'single'|'interval')}><option value="interval">Interval</option><option value="single">Single value</option></select></label></div>
      <div className="flex flex-wrap gap-2"><label>{queryMode==='single'?'Value':'Start'} <input className="w-20 rounded border bg-transparent" value={start} onChange={e=>setStart(e.target.value)}/></label>{queryMode==='interval'&&<><label>End <input className="w-20 rounded border bg-transparent" value={end} onChange={e=>setEnd(e.target.value)}/></label><label>Step <input className="w-20 rounded border bg-transparent" value={step} onChange={e=>setStep(e.target.value)}/></label></>}<button type="button" className="rounded border p-1" onClick={()=>generate()}>Add intersections to table</button><button type="button" className="rounded border p-1" onClick={()=>generate(true)}>Sample selected curves</button></div></div>}
      {vectorMessage&&<p role="status">{vectorMessage}</p>}
      <p className="text-slate-500">Raw stroked paths are candidates; complex clipping, hidden layers and occlusion may differ from the rendered image. Check the overlay and choose the intended path. Filled-only curves can be traced manually.</p>
    </fieldset>
    {message&&<div role="status" className="text-xs">{message} <button type="button" className="underline" onClick={()=>setRetry(v=>v+1)}>Retry</button></div>}
    {image&&<div className="max-h-[65vh] overflow-auto rounded border"><div className="relative" style={{width:zoom+'%'}}><img src={image} alt="Original chart crop" className="block w-full select-none" draggable={false}/><svg className="absolute inset-0 h-full w-full cursor-crosshair" viewBox="0 0 1000 1000" preserveAspectRatio="none" onClick={clickPoint} aria-label="Chart point selection">
      {chosen&&<path d={curveSvg(chosen)} fill="none" stroke="#f97316" strokeWidth="2.5" vectorEffect="non-scaling-stroke" pointerEvents="none"/>}
      {(['x','y'] as const).flatMap(axis=>draft[axis].anchors.map((a,i)=>a&&<g key={axis+i}><circle cx={a.point.x*1000} cy={a.point.y*1000} r="7" fill="#2563eb" stroke="white" vectorEffect="non-scaling-stroke"/><text x={a.point.x*1000+10} y={a.point.y*1000-10} fontSize="24" fill="#2563eb" stroke="white" strokeWidth=".5">{axis.toUpperCase()}{i+1}</text></g>))}
      {baseline!==undefined&&<line x1="0" x2="1000" y1={baseline*1000} y2={baseline*1000} stroke="#d97706" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" pointerEvents="none"/>}
      {draft.yRight?.anchors.map((a,i)=>a&&<circle key={'r'+i} cx={a.point.x*1000} cy={a.point.y*1000} r="7" fill="#9333ea" stroke="white"/>)}
      {draft.samples.filter(s=>s.located!==false).map(s=><circle key={s.id} cx={s.point.x*1000} cy={s.point.y*1000} r={s.id===selected?12:6} fill={s.id===selected?'#f97316':'#16a34a'} stroke="white" vectorEffect="non-scaling-stroke"/>)}
    </svg></div></div>}
    {(test.x===null||test.y===null)&&<p className="text-xs text-amber-700 dark:text-amber-300">Some axis values are unavailable. You can still collect points, edit values and export partial data.</p>}
    <div className="space-y-1 text-xs"><div className="flex flex-wrap gap-2"><button type="button" className="rounded border p-1" onClick={()=>setMarked(displayed.map(s=>s.id))}>Select page</button><button type="button" className="rounded border p-1" onClick={()=>setMarked(draft.samples.map(s=>s.id))}>Select all</button><button type="button" className="rounded border p-1" onClick={()=>setMarked([])}>Clear selection</button><button type="button" className="rounded border p-1" onClick={()=>{onChange(prev=>bulkRows(prev,new Set(marked),'delete'));setMarked([]);}}>Remove selected</button><button type="button" className="rounded border p-1" onClick={()=>onChange(prev=>bulkRows(prev,new Set(marked),'rename',series))}>Rename selected</button><button type="button" className="rounded border p-1" onClick={()=>onChange(prev=>bulkRows(prev,new Set(marked),'reset'))}>Reset selected values</button></div><details><summary>Paste X/Y values from spreadsheet</summary><textarea aria-label="Paste X Y rows" className="w-full rounded border bg-transparent p-1" value={paste} onChange={e=>setPaste(e.target.value)} rows={3} placeholder="Two tab-separated numeric columns"/><button type="button" className="rounded border p-1" onClick={()=>{onChange(prev=>appendPastedRows(prev,paste,series,activeY));setPaste('');}}>Append pasted rows</button></details><div className="flex gap-2"><button type="button" disabled={page===0} onClick={()=>setRowPage(page-1)}>Previous</button><span>Page {page+1}/{pageCount} · {marked.length} selected</span><button type="button" disabled={page+1>=pageCount} onClick={()=>setRowPage(page+1)}>Next</button></div></div>
    <div className="max-h-72 overflow-auto"><table className="w-full text-xs"><thead><tr><th>Select</th><th>Point</th><th>Series</th><th>Category</th><th>Y axis</th>{draft.samples.some(s=>s.pieShare!==undefined)&&<th>Pie share (%)</th>}<th>{draft.x.label||'X'}</th><th>{draft.samples.some(s=>s.yAxis==='right')?'Y value (L/R)':draft.y.label||'Y'}</th><th>Action</th></tr></thead><tbody>
      {displayed.map(s=>{const v=sampleValues(draft,s);return <tr key={s.id} className={selected===s.id?'bg-blue-100 dark:bg-blue-950':''}><td><input type="checkbox" aria-label={'Select row '+s.id} checked={marked.includes(s.id)} onChange={e=>setMarked(prev=>e.target.checked?[...prev,s.id]:prev.filter(id=>id!==s.id))}/></td><td><button type="button" onClick={()=>setSelected(s.id)} className="underline" title={s.located===false?'Pasted data (no source location)':'Highlight source point'}>{s.id}</button></td><td><input aria-label={'Series for point '+s.id} className="w-full rounded border bg-transparent p-1" value={s.series} onChange={e=>onChange(prev=>({...prev,samples:prev.samples.map(row=>row.id===s.id?{...row,series:e.target.value}:row)}))}/>{s.method==='interpolated'&&<span className="text-xs">Estimated</span>}</td><td><input aria-label={'Category for point '+s.id} className="w-full rounded border bg-transparent" value={s.category??''} onChange={e=>onChange(prev=>({...prev,samples:prev.samples.map(row=>row.id===s.id?{...row,category:e.target.value}:row)}))}/></td><td><select aria-label={'Y axis for point '+s.id} value={s.yAxis??'left'} onChange={e=>onChange(prev=>({...prev,samples:prev.samples.map(row=>row.id===s.id?{...row,yAxis:e.target.value as 'left'|'right'}:row)}))}><option value="left">L</option><option value="right">R</option></select></td>{draft.samples.some(s=>s.pieShare!==undefined)&&<td>{s.pieShare!==undefined&&<input aria-label={'Pie share '+s.id} type="number" className="w-20 rounded border bg-transparent" value={s.pieShare} onChange={e=>{const n=e.target.valueAsNumber;if(Number.isFinite(n))onChange(prev=>({...prev,samples:prev.samples.map(row=>row.id===s.id?{...row,pieShare:n}:row)}));}}/>}</td>}{(['x','y'] as const).map(axis=><td key={axis}><input aria-label={axis.toUpperCase()+' value for point '+s.id} className="w-full min-w-16 rounded border bg-transparent p-1" value={(axis==='x'?s.overrideX:s.overrideY)??formatValue(v[axis])} onFocus={()=>setSelected(s.id)} onChange={e=>{const k=axis==='x'?'overrideX':'overrideY';onChange(prev=>({...prev,samples:prev.samples.map(row=>row.id===s.id?{...row,[k]:e.target.value}:row)}));}}/></td>)}<td><button type="button" className="underline" onClick={()=>onChange(prev=>({...prev,samples:prev.samples.map(row=>{if(row.id!==s.id||row.located===false)return row;const copy={...row};delete copy.overrideX;delete copy.overrideY;return copy;})}))}>Reset values</button> <button type="button" className="underline" onClick={()=>onChange(prev=>({...prev,samples:prev.samples.filter(row=>row.id!==s.id)}))}>Remove</button></td></tr>;})}
    </tbody></table></div>
    <div className="flex flex-wrap gap-2 text-xs"><span>{draft.samples.length} points</span><button type="button" className="rounded border p-1" onClick={()=>{void navigator.clipboard.writeText(chartCsv(draft)).then(()=>setMessage('CSV copied.'),()=>setMessage('Clipboard unavailable; download CSV instead.'));}}>Copy CSV</button><button type="button" className="rounded border p-1" onClick={()=>download('chart-page-'+(region.pageIndex+1)+'.csv',chartCsv(draft),'text/csv;charset=utf-8')}>CSV</button>{draft.samples.some(s=>s.batchId)&&<button type="button" className="rounded border p-1" onClick={()=>{const csv=wideBatchCsv(draft);if(csv!==null)download('chart-batch-wide.csv',csv,'text/csv;charset=utf-8');}}>Wide batch CSV</button>}<button type="button" className="rounded border p-1" onClick={()=>download('chart-page-'+(region.pageIndex+1)+'.json',JSON.stringify({version:1,region:{id:region.id,pageIndex:region.pageIndex,bbox:region.bbox,documentFingerprint:region.documentFingerprint},draft},null,2),'application/json')}>Save chart JSON</button><label className="rounded border p-1 cursor-pointer">Restore JSON<input type="file" accept=".json,application/json" className="sr-only" onChange={e=>{const file=e.target.files?.[0];if(file)void importChart(file);e.target.value='';}}/></label><button type="button" className="rounded border p-1" onClick={()=>void chartXlsx(draft).then(bytes=>download('chart-page-'+(region.pageIndex+1)+'.xlsx',new Blob([Uint8Array.from(bytes)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),error=>setMessage(String(error)))}>Excel</button>{(onInsertWriter||onQueueWriter)&&<button type="button" className="rounded border p-1" onClick={()=>void insertWriter()}>{onInsertWriter?'Insert into Writer':'Add to Writer queue'}</button>}{draft.samples.some(s=>s.batchId)&&<><button type="button" className="rounded border p-1" onClick={()=>void chartXlsx(draft,true).then(bytes=>download('chart-batch-wide.xlsx',new Blob([Uint8Array.from(bytes)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),error=>setMessage(String(error)))}>Wide batch Excel</button>{(onInsertWriter||onQueueWriter)&&<button type="button" className="rounded border p-1" onClick={()=>void insertWriter(true)}>Wide batch to Writer</button>}</>}<button type="button" className="rounded border p-1" onClick={()=>void saveWriterReport()}>Writer report (auto-flow)</button>{draft.samples.some(s=>s.batchId)&&<button type="button" className="rounded border p-1" onClick={()=>void saveWriterReport(true)}>Wide Writer report (auto-flow)</button>}<span>Chart edits included in project save.</span></div>
  </section>;
}
