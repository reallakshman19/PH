import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import { captureEngineeringData, currentPdfSourceBytes, useEngineeringData } from '@/core/engineering-workspace/store';
import { buildMtoGrid, checkedMtoGeometry, reviewMtoRows, suggestedMtoColumns, type MtoColumns, type MtoGrid } from '@/core/engineering-workspace/regionMto';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';

const button='rounded border px-2 py-1 disabled:opacity-50';

function MaterialCrop({image}:{image:Uint8Array}) {
  const attach=useCallback((node:HTMLImageElement|null)=>{
    if(!node)return;
    const url=URL.createObjectURL(new Blob([image.slice().buffer],{type:'image/png'}));
    node.src=url;
    return ()=>{node.removeAttribute('src');URL.revokeObjectURL(url);};
  },[image]);
  return <img ref={attach} className="mt-1 max-w-full" alt="Original material table crop" />;
}

export function RegionMtoReview({document,page,owner,region,onBack,onLoaded}:{
  document:PDFDocumentProxy; page:PDFPageProxy; owner:DocumentMutationOwner; region:SourceRegion;
  onBack:()=>void; onLoaded:()=>void;
}) {
  const {objects}=useEngineeringData();
  const request=useRef<AbortController|null>(null);
  const [preview,setPreview]=useState<{grid:MtoGrid;image:Uint8Array}>();
  const [columns,setColumns]=useState<MtoColumns>({tag:-1,description:-1,quantity:-1});
  const [selection,setSelection]=useState<{basis:typeof objects;checked:number[]}>({basis:objects,checked:[]});
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [reading,setReading]=useState(false);
  const checked=selection.basis===objects?selection.checked:[];
  const rows=preview?reviewMtoRows(preview.grid,columns,objects,region.pageNumber):[];
  const batch=checkedMtoGeometry(rows,checked);
  useEffect(()=>()=>request.current?.abort(),[]);

  async function read() {
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller;
    setReading(true);setError('');setStatus('');setPreview(undefined);
    setSelection({basis:objects,checked:[]});
    try {
      const {reviewGuidedOcrRegion}=await import('@/core/ocr/guidedRegionOcr');
      const output=await reviewGuidedOcrRegion({document,page,owner,region:{...region,ocrProfile:'ruled-table'},signal:controller.signal});
      if(controller.signal.aborted||!isDocumentMutationOwnerCurrent(owner))return;
      if(output.kind!=='table'||!output.table) {
        setStatus('No reliable table grid found. Redraw the rectangle around one complete ruled material table, including its header and borders.');
        return;
      }
      const grid=buildMtoGrid(output.table,output.nativeByCell);
      setColumns(suggestedMtoColumns(grid.columns));
      setPreview({grid,image:output.sourceImage});
    } catch(reason) {
      if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Could not preview the material table.');
    } finally {
      if(request.current===controller){request.current=null;setReading(false);}
    }
  }

  function send() {
    if(!batch || !preview)return;
    const current=captureEngineeringData(currentPdfSourceBytes());
    if(!isDocumentMutationOwnerCurrent(owner)||current?.objects!==objects) {
      setSelection({basis:objects,checked:[]});
      setError('Source PDF or Canvas geometry changed. Review the rows and check them again.');
      return;
    }
    const live=checkedMtoGeometry(reviewMtoRows(preview.grid,columns,current.objects,region.pageNumber),checked);
    if(!live || live.view!==batch.view || live.ids.join()!==batch.ids.join()) {
      setError('The checked rows no longer match the same Canvas geometry.');
      return;
    }
    useCanvasPresentation.getState().showGeometry(live.ids,live.view,region.pageNumber);
    onLoaded();
  }

  return <section aria-label="Material table review" className="min-h-0 flex-1 space-y-2 overflow-auto p-3 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} onClick={onBack}>Back to Source Regions</button>
      <h3 className="font-semibold">Material table · Source page {region.pageNumber}</h3>
    </div>
    <p>Read the marked table only. To load a row, its PDF text tag must match exactly one already-tagged Canvas object on this source page. OCR candidates do not load geometry.</p>
    <button className={button} type="button" disabled={reading} onClick={()=>void read()}>
      {preview?'Read table again':'Read material table'}
    </button>
    {reading&&<><span role="status">Reading marked material table…</span>
      <button className={button} type="button" onClick={()=>{request.current?.abort();setStatus('Material table read cancelled.');}}>Cancel read</button></>}
    {status&&<p role="status">{status}</p>}
    {error&&<p role="alert">{error}</p>}
    {preview&&<>
      <details><summary>View source crop</summary><MaterialCrop image={preview.image} /></details>
      <div className="flex flex-wrap gap-2">
        {([{key:'tag',name:'Tag column'},{key:'description',name:'Description column'},{key:'quantity',name:'Quantity column'}] as const).map(({key,name})=>
          <label key={key}>{name} <select className="rounded border p-1 dark:bg-slate-900" value={columns[key]} onChange={e=>{
            setColumns({...columns,[key]:Number(e.target.value)});
            setSelection({basis:objects,checked:[]});
          }}>
            <option value={-1}>{key==='tag'?'Choose a column':'Not selected'}</option>
            {preview.grid.columns.map((column,index)=><option key={index} value={index}>{index+1}. {column}</option>)}
          </select></label>)}
      </div>
      <div className="overflow-auto"><table aria-label="Material table rows" className="w-full border-collapse">
        <thead><tr>{['Load','Row','Tag','Evidence','Description','Quantity','Canvas link'].map(label=><th key={label} scope="col" className="border px-2 py-1 text-left">{label}</th>)}</tr></thead>
        <tbody>{rows.map(row=><tr key={row.rowNumber}>
          <td className="border px-2 py-1"><input type="checkbox" aria-label={`Load row ${row.rowNumber}: ${row.tag||'unread tag'}`}
            disabled={!row.link} checked={checked.includes(row.rowNumber)} onChange={e=>{
              const next=e.target.checked?[...checked,row.rowNumber]:checked.filter(n=>n!==row.rowNumber);
              setSelection({basis:objects,checked:next});setError('');
            }} /></td>
          {[row.rowNumber,row.tag||'—',row.tagEvidence,row.description||'—',row.quantity||'—',row.status].map((value,i)=>
            <td key={i} className="border px-2 py-1">{value}</td>)}
        </tr>)}</tbody>
      </table></div>
      {!rows.length&&<p role="status">No readable rows below the table header.</p>}
      {checked.length>0&&!batch&&<p role="status">Choose checked rows of one geometry type at a time.</p>}
      <button type="button" className={button} disabled={!batch} onClick={send}>Load checked to Canvas</button>
    </>}
  </section>;
}
