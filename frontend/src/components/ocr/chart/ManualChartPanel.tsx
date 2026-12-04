import React from 'react';
import type { OcrRegion } from '@/core/ocr/ocrRegionModel';
import { resolveOcrRegionPageInput } from '@/core/ocr/ocrRegionRasterBridge';
import { chartCsv, formatValue, recoverPoint, sampleValues, type ChartDraft, type Point, type Scale } from '@/core/chart/manualChart';

type Props = { region: OcrRegion; pdfBytes: Uint8Array; draft: ChartDraft; onChange: React.Dispatch<React.SetStateAction<ChartDraft>> };
type Pick = 'x0' | 'x1' | 'y0' | 'y1' | 'point';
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
  React.useEffect(()=>{
    const controller=new AbortController();
    let url='';
    setImage('');setMessage('Rendering chart region…');
    void resolveOcrRegionPageInput({region,pdfBytes,mimeType:'image/png',preprocessing:{mode:'none'},suppressAnnotations:true,maxCanvasPixels:8_000_000,signal:controller.signal})
      .then(result=>{
        if(controller.signal.aborted)return;
        const bytes=result.rasterizedPage?.imageBytes;
        if(!bytes?.length)throw new Error('No rendered pixels returned.');
        url=URL.createObjectURL(new Blob([Uint8Array.from(bytes)],{type:'image/png'}));
        setImage(url);setMessage('');
      }).catch((error:unknown)=>{if(!controller.signal.aborted)setMessage(error instanceof Error?error.message:String(error));});
    return()=>{controller.abort();if(url)URL.revokeObjectURL(url);};
  },[region,pdfBytes,retry]);
  function clickPoint(event: React.MouseEvent<SVGSVGElement>) {
    const box=event.currentTarget.getBoundingClientRect();
    if(!box.width||!box.height)return;
    const p:Point={x:(event.clientX-box.left)/box.width,y:(event.clientY-box.top)/box.height};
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
    <header className="flex flex-wrap items-center justify-between gap-2"><strong>Chart to Table</strong><span className="text-xs">Page {region.pageIndex+1} · Manual digitization</span></header>
    <p className="text-xs">Pick two known positions on each axis, enter their printed values, then click data points on the chart. Correct values directly in the table.</p>
    <div className="grid gap-2 sm:grid-cols-2">
      {(['x','y'] as const).map(axis=><fieldset key={axis} className="space-y-1 rounded border p-2"><legend>{axis.toUpperCase()} axis</legend>
        <label className="block text-xs">Column name <input className="w-full rounded border bg-transparent p-1" value={draft[axis].label} onChange={e=>setAxis(axis,{label:e.target.value})}/></label>
        <label className="block text-xs">Scale <select className="w-full rounded border bg-transparent p-1" value={draft[axis].scale} onChange={e=>setAxis(axis,{scale:e.target.value as Scale})}><option value="linear">Linear</option><option value="log">Logarithmic</option></select></label>
        {([0,1] as const).map(i=><div key={i} className="flex items-center gap-1"><button type="button" className={'rounded border p-1 text-xs '+(pick===axis+i?'bg-blue-600 text-white':'')} onClick={()=>setPick((axis+i) as Pick)}>Pick {axis.toUpperCase()}{i+1}</button><input aria-label={axis.toUpperCase()+' anchor '+(i+1)+' value'} className="min-w-0 flex-1 rounded border bg-transparent p-1" disabled={!draft[axis].anchors[i]} placeholder="Value" value={draft[axis].anchors[i]?.value??''} onChange={e=>setAnchorValue(axis,i,e.target.value)}/></div>)}
      </fieldset>)}
    </div>
    <div className="flex flex-wrap items-center gap-2 text-xs"><button type="button" className={'rounded border p-1 '+(pick==='point'?'bg-blue-600 text-white':'')} onClick={()=>setPick('point')}>Add data points</button><label>Series <input className="rounded border bg-transparent p-1" value={series} onChange={e=>setSeries(e.target.value)}/></label><label>Zoom <select value={zoom} onChange={e=>setZoom(Number(e.target.value))}><option value={100}>100%</option><option value={150}>150%</option><option value={200}>200%</option><option value={300}>300%</option></select></label></div>
    {message&&<div role="status" className="text-xs">{message} <button type="button" className="underline" onClick={()=>setRetry(v=>v+1)}>Retry</button></div>}
    {image&&<div className="max-h-[65vh] overflow-auto rounded border"><div className="relative" style={{width:zoom+'%'}}><img src={image} alt="Original chart crop" className="block w-full select-none" draggable={false}/><svg className="absolute inset-0 h-full w-full cursor-crosshair" viewBox="0 0 1000 1000" preserveAspectRatio="none" onClick={clickPoint} aria-label="Chart point selection">
      {(['x','y'] as const).flatMap(axis=>draft[axis].anchors.map((a,i)=>a&&<g key={axis+i}><circle cx={a.point.x*1000} cy={a.point.y*1000} r="7" fill="#2563eb" stroke="white" vectorEffect="non-scaling-stroke"/><text x={a.point.x*1000+10} y={a.point.y*1000-10} fontSize="24" fill="#2563eb" stroke="white" strokeWidth=".5">{axis.toUpperCase()}{i+1}</text></g>))}
      {draft.samples.map(s=><circle key={s.id} cx={s.point.x*1000} cy={s.point.y*1000} r={s.id===selected?12:6} fill={s.id===selected?'#f97316':'#16a34a'} stroke="white" vectorEffect="non-scaling-stroke"/>)}
    </svg></div></div>}
    {(test.x===null||test.y===null)&&<p className="text-xs text-amber-700 dark:text-amber-300">Some axis values are unavailable. You can still collect points, edit values and export partial data.</p>}
    <div className="max-h-72 overflow-auto"><table className="w-full text-xs"><thead><tr><th>Point</th><th>Series</th><th>{draft.x.label||'X'}</th><th>{draft.y.label||'Y'}</th><th>Action</th></tr></thead><tbody>
      {draft.samples.map(s=>{const v=sampleValues(draft,s);return <tr key={s.id} className={selected===s.id?'bg-blue-100 dark:bg-blue-950':''}><td><button type="button" onClick={()=>setSelected(s.id)} className="underline">{s.id}</button></td><td>{s.series}</td>{(['x','y'] as const).map(axis=><td key={axis}><input aria-label={axis.toUpperCase()+' value for point '+s.id} className="w-full min-w-16 rounded border bg-transparent p-1" value={(axis==='x'?s.overrideX:s.overrideY)??formatValue(v[axis])} onFocus={()=>setSelected(s.id)} onChange={e=>{const k=axis==='x'?'overrideX':'overrideY';onChange(prev=>({...prev,samples:prev.samples.map(row=>row.id===s.id?{...row,[k]:e.target.value}:row)}));}}/></td>)}<td><button type="button" className="underline" onClick={()=>onChange(prev=>({...prev,samples:prev.samples.map(row=>{if(row.id!==s.id)return row;const copy={...row};delete copy.overrideX;delete copy.overrideY;return copy;})}))}>Reset values</button> <button type="button" className="underline" onClick={()=>onChange(prev=>({...prev,samples:prev.samples.filter(row=>row.id!==s.id)}))}>Remove</button></td></tr>;})}
    </tbody></table></div>
    <div className="flex flex-wrap gap-2 text-xs"><span>{draft.samples.length} points</span><button type="button" className="rounded border p-1" onClick={()=>{void navigator.clipboard.writeText(chartCsv(draft)).then(()=>setMessage('CSV copied.'),()=>setMessage('Clipboard unavailable; download CSV instead.'));}}>Copy CSV</button><button type="button" className="rounded border p-1" onClick={()=>download('chart-page-'+(region.pageIndex+1)+'.csv',chartCsv(draft),'text/csv;charset=utf-8')}>CSV</button><button type="button" className="rounded border p-1" onClick={()=>download('chart-page-'+(region.pageIndex+1)+'.json',JSON.stringify({version:1,region:{id:region.id,pageIndex:region.pageIndex,bbox:region.bbox,documentFingerprint:region.documentFingerprint},draft},null,2),'application/json')}>Save chart JSON</button></div>
  </section>;
}
