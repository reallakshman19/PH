import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { downloadBlob } from '@/core/document/download';
import { useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import { captureEngineeringData, currentPdfSourceBytes, useEngineeringData } from '@/core/engineering-workspace/store';
import { buildReviewedMtoTables, checkedMtoGeometry, reviewMtoRows, suggestedMtoColumns, editableMtoFields, suggestedEditableMtoColumns, exportMtoCsv, EDITABLE_MTO_FIELDS, type EditableMtoColumns, type EditableMtoField, type ReviewedMtoTable } from '@/core/engineering-workspace/regionMto';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';

const button='document-review-button rounded border px-2 py-1 disabled:opacity-50';

function MaterialCrop({image}:{image:Uint8Array}) {
  const attach=useCallback((node:HTMLImageElement|null)=>{
    if(!node)return;
    const url=URL.createObjectURL(new Blob([image.slice().buffer],{type:'image/png'}));
    node.src=url;
    return ()=>{node.removeAttribute('src');URL.revokeObjectURL(url);};
  },[image]);
  return <img ref={attach} className="mt-1 max-w-full" alt="Original material table crop" />;
}

export function RegionMtoReview({document,page,owner,region,onBack,onLoaded,onRedraw,independent=false}:{
  document:PDFDocumentProxy; page:PDFPageProxy; owner:DocumentMutationOwner; region:SourceRegion;
  onBack:()=>void; onLoaded:()=>void; onRedraw?:()=>void; independent?:boolean;
}) {
  const {objects}=useEngineeringData();
  const request=useRef<AbortController|null>(null);
  const [review,setReview]=useState<{tables:ReviewedMtoTable[];image:Uint8Array}>();
  const [selectedTable,setSelectedTable]=useState<string>();
  const selected=review?.tables.find(table=>table.id===selectedTable)??review?.tables[0];
  const preview=selected&&review?{...selected,image:review.image}:undefined;
  const [columns,setColumns]=useState<EditableMtoColumns>({tag:-1,description:-1,quantity:-1,unit:-1});
  const [selection,setSelection]=useState<{basis:typeof objects;checked:number[]}>();
  const [edits,setEdits]=useState<Record<number,Partial<Record<EditableMtoField,string>>>>({});
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [reading,setReading]=useState(false);
  const checked=selection?.basis===objects ? selection.checked : [];
  const rows=preview?reviewMtoRows(preview.grid,columns,objects,region.pageNumber):[];
  const draftRows=independent && preview ? rows.map(row=>({ ...row, fields:editableMtoFields(preview.grid,row.rowNumber,columns,edits[row.rowNumber]) })) : [];
  const conflictingTags=new Set<string>();
  const seenTags=new Set<string>();
  for(const row of draftRows) {
    const tag=row.fields.tag.value.trim();
    if(tag && seenTags.has(tag))conflictingTags.add(tag);
    seenTags.add(tag);
  }
  // Review-only edits may change exports, never the identity used to select Canvas geometry.
  const eligibleRows=rows.filter(row=>!independent || (
    edits[row.rowNumber]?.tag===undefined && !conflictingTags.has(row.tag)
  ));
  const batch=checkedMtoGeometry(eligibleRows,checked);

  const read=useCallback(async () => {
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller;
    setReading(true);setError('');setStatus('');setReview(undefined);setSelectedTable(undefined);
    setSelection(undefined);setEdits({});
    try {
      const {reviewGuidedOcrRegion}=await import('@/core/ocr/guidedRegionOcr');
      const output=await reviewGuidedOcrRegion({document,page,owner,region:{...region,ocrProfile:'ruled-table'},signal:controller.signal});
      if(controller.signal.aborted||!isDocumentMutationOwnerCurrent(owner))return;
      const tables=output.kind==='table'?buildReviewedMtoTables(output,independent):[];
      if(!tables.length){
        setStatus('No reliable table grid found. Redraw the rectangle around one complete ruled material table, including its header and borders.');
        return;
      }
      const first=tables[0];
      setColumns(independent?suggestedEditableMtoColumns(first.grid.columns):{...suggestedMtoColumns(first.grid.columns),unit:-1});
      setSelectedTable(first.id);
      setReview({tables,image:output.sourceImage});
    } catch(reason) {
      if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Could not preview the material table.');
    } finally {
      if(request.current===controller){request.current=null;setReading(false);}
    }
  }, [document,page,owner,region,independent]);
  useEffect(()=>{
    let active=true;
    if(independent)queueMicrotask(()=>{if(active)void read();});
    return ()=>{active=false;request.current?.abort();request.current=null;};
  },[read,independent]);

  function send() {
    if(!batch || !preview)return;
    const current=captureEngineeringData(currentPdfSourceBytes());
    if(!isDocumentMutationOwnerCurrent(owner)||current?.objects!==objects) {
      setSelection({basis:objects,checked:[]});
      setError('Source PDF or Canvas geometry changed. Review the rows and check them again.');
      return;
    }
    const live=checkedMtoGeometry(reviewMtoRows(preview.grid,columns,current.objects,region.pageNumber).filter(row=>!independent || eligibleRows.some(eligible=>eligible.rowNumber===row.rowNumber)),checked);
    if(!live || live.view!==batch.view || live.ids.join()!==batch.ids.join()) {
      setError('The checked rows no longer match the same Canvas geometry.');
      return;
    }
    useCanvasPresentation.getState().showGeometry(live.ids,live.view,region.pageNumber);
    onLoaded();
  }

  return <section aria-label="Material table review" className="document-review-surface min-h-0 flex-1 space-y-2 overflow-auto p-3 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} onClick={onBack}>{independent?'Back to PDF':'Back to Source Regions'}</button>
      {independent&&<button type="button" className={button} onClick={onRedraw}>Redraw region</button>}
      <h3 className="font-semibold">{independent?'Read MTO · PDF page':'Material table · Source page'} {region.pageNumber}</h3>
    </div>
    <p>{independent
      ? 'Review and edit the captured material rows, then export what you check. This does not change your PDF. Only a unique native PDF tag can link to existing Canvas geometry.'
      : 'Read the marked table only. To load a row, its PDF text tag must match exactly one already-tagged Canvas object on this source page. OCR candidates do not load geometry.'}</p>
    <button className={button} type="button" disabled={reading} onClick={()=>void read()}>
      {preview?'Read table again':'Read material table'}
    </button>
    {reading&&<><span role="status">Reading marked material table…</span>
      <button className={button} type="button" onClick={()=>{request.current?.abort();setStatus('Material table read cancelled.');}}>Cancel read</button></>}
    {status&&<p role="status">{status}</p>}
    {error&&<p role="alert">{error}</p>}
    {review&&review.tables.length>1&&<label>Detected material tables
      <select className="document-review-field rounded border p-1" aria-label="Detected material table" value={preview?.id} onChange={event=>{
        const next=review.tables.find(table=>table.id===event.target.value);
        if(!next)return;
        setSelectedTable(next.id);setSelection(undefined);setEdits({});setError('');
        setColumns(independent?suggestedEditableMtoColumns(next.grid.columns):{...suggestedMtoColumns(next.grid.columns),unit:-1});
      }}>{review.tables.map((table,index)=><option key={table.id} value={table.id}>Table {index+1} — {table.grid.rows.length} data rows</option>)}</select>
    </label>}
    {preview?.warnings.map((warning,index)=><p key={index} role="status">{warning}</p>)}
    {preview&&independent&&<>
      <p>Changing a column clears edits to that column. Reading again or redrawing starts a new review.</p>
      <details><summary>View source crop</summary><MaterialCrop image={preview.image} /></details>
      <div className="flex flex-wrap gap-2">
        {EDITABLE_MTO_FIELDS.map(field=><label key={field}>{field[0].toUpperCase()+field.slice(1)} column
          <select className="document-review-field ml-1 rounded border p-1" value={columns[field]} onChange={e=>{
            setColumns({...columns,[field]:Number(e.target.value)});
            setEdits(previous=>Object.fromEntries(Object.entries(previous).map(([key,value])=>{
              const next={...value};delete next[field];return [key,next];
            })));
            setSelection(undefined);
          }}>
            <option value={-1}>Not selected</option>
            {preview.grid.columns.map((column,index)=><option key={index} value={index}>{index+1}. {column}</option>)}
          </select>
        </label>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} disabled={!draftRows.length} onClick={()=>setSelection({basis:objects,checked:draftRows.map(row=>row.rowNumber)})}>Select all rows</button>
        <button type="button" className={button} disabled={!checked.length} onClick={()=>setSelection(undefined)}>Clear selection</button>
        <button type="button" className={button} disabled={!checked.length} onClick={()=>{
          if(!isDocumentMutationOwnerCurrent(owner))return;
          const csv=exportMtoCsv(draftRows.filter(row=>checked.includes(row.rowNumber)).map(row=>row.fields));
          downloadBlob(new Blob([csv],{type:'text/csv;charset=utf-8'}),`material-table-page-${region.pageNumber}.csv`);
        }}>Export checked rows as CSV</button>
        <button type="button" className={button} disabled={!batch} onClick={send}>Load checked to Canvas</button>
      </div>
      <div className="overflow-x-auto">
        <table aria-label="Editable material table" className="w-full border-collapse">
          <thead><tr>{['Select','Row','Tag','Description','Quantity','Unit','Canvas link'].map(label=>
            <th key={label} scope="col" className="border px-2 py-1 text-left">{label}</th>)}</tr></thead>
          <tbody>{draftRows.map(row=><tr key={row.rowNumber}>
            <td className="border px-2 py-1"><input type="checkbox" aria-label={`Select material row ${row.rowNumber}`}
              checked={checked.includes(row.rowNumber)} onChange={event=>setSelection({basis:objects,checked:event.target.checked?[...checked,row.rowNumber]:checked.filter(n=>n!==row.rowNumber)})}/></td>
            <th scope="row" className="border px-2 py-1">{row.rowNumber}</th>
            {EDITABLE_MTO_FIELDS.map(field=><td className="border px-2 py-1" key={field}>
              <input type="text" className="document-review-field min-w-20 rounded border px-1 py-1"
                aria-label={`${field[0].toUpperCase()+field.slice(1)} row ${row.rowNumber}`} value={row.fields[field].value}
                onChange={event=>{
                  const value=event.target.value;
                  setEdits(previous=>({...previous,[row.rowNumber]:{...previous[row.rowNumber],[field]:value}}));
                  setError('');
                }}/>
              <div className="text-xs text-slate-600 dark:text-slate-300">{row.fields[field].evidence}</div>
            </td>)}
            <td className="border px-2 py-1">{edits[row.rowNumber]?.tag!==undefined?'Edited tag is not linked'
              :conflictingTags.has(row.tag)?'Repeated tag in this table':row.status}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {!draftRows.length&&<p role="status">No readable rows below the table header.</p>}
      {checked.length>0&&!batch&&<p role="status">To load into Canvas, select only uniquely linked rows of one geometry type. You can still export any selected rows.</p>}
    </>}
    {preview&&!independent&&<>
      <details><summary>View source crop</summary><MaterialCrop image={preview.image} /></details>
      <div className="flex flex-wrap gap-2">
        {([{key:'tag',name:'Tag column'},{key:'description',name:'Description column'},{key:'quantity',name:'Quantity column'}] as const).map(({key,name})=>
          <label key={key}>{name} <select className="document-review-field rounded border p-1" value={columns[key]} onChange={e=>{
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
