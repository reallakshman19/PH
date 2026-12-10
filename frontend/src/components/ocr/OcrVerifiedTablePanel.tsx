import { createVerifiedTableOutputGrid } from '@/core/ocr/verified-table/verifiedTableOutputGrid';
import { OcrTableGridInteractiveAdjuster } from './canvas/OcrTableGridInteractiveAdjuster';
import type { OcrTableBlock } from '@/core/ocr/types';
import { verifiedTableToWriter, availableTableReading } from '@/core/ocr/verified-table/verifiedTableToWriter';
import { insertOcrTableIntoCurrentWriter } from '@/core/ocr/ocrWriterBridge';
import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@/components/ui/Button';
import { downloadBlob } from '@/core/document/download';
import { formatVerifiedTableCsv } from '@/core/ocr/export/verifiedTableCsv';
import { createOcrExecutionPolicy, type OcrExecutionPolicy } from '@/core/ocr/ocrExecutionPolicy';
import { OCR_AREA_CLEANUP_LABELS, planRuledTableArea } from '@/core/ocr/ocrAreaProcessing';
import type { OcrRegion } from '@/core/ocr/ocrRegionModel';
import { rasterizeOcrRegionToPageInput } from '@/core/ocr/ocrRegionRasterBridge';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { readVerifiedTable } from '@/core/ocr/verified-table/verifiedTableClient';
import type { VerifiedTableNativeSource } from '@/core/ocr/verified-table/verifiedTableNativeSource';
import type { DraftRect } from '@/core/ocr/verified-table/verifiedTableGeometry';
import type { OcrEnginePageInput } from '@/core/ocr/engines/ocrEngineContract';
import type { VerifiedTableDraft } from '@/core/ocr/verified-table/verifiedTableClient';
import { NativeTableFormulaReview } from './NativeTableFormulaReview';
import { useSessionStore } from '@/core/session/store';

function sourceIdentity(region: OcrRegion) {
  const { x, y, width, height } = region.bbox;
  return JSON.stringify([
    region.id, region.documentFingerprint, region.pageId, region.pageIndex,
    region.geometryProvenance, region.imageCleanup, x, y, width, height,
  ]);
}

function gridIdentity(draft: VerifiedTableDraft) {
  return JSON.stringify([draft.width, draft.height, draft.rows.map((row) =>
    row.map(({ id, sourceRect }) => [id, sourceRect]),
  )]);
}

export function OcrVerifiedTablePanel({ region, pdfBytes, processingPolicy }: {
  region: OcrRegion;
  pdfBytes: Uint8Array;
  processingPolicy?: OcrExecutionPolicy;
}) {
  const owner = useSessionStore(useShallow((session) => ({
    key: session.documentKey,
    revision: session.activeRevisionId,
    pageId: session.pageGraph?.pages[region.pageIndex]?.pageId,
  })));
  const ocrFingerprint = useOcrStore((state) => state.documentFingerprint);
  const profileId = useOcrStore(state => state.profileId);
  const isSupported = region.geometryProvenance === 'pdf-user-space-v2'
    && Boolean(owner.pageId)
    && (!region.pageId || region.pageId === owner.pageId)
    && ocrFingerprint === region.documentFingerprint;
  if (!isSupported) return null;
  const identity = sourceIdentity(region);
  const plan = planRuledTableArea(region, processingPolicy ?? createOcrExecutionPolicy(), profileId);
  return (
    <TableReview
      key={JSON.stringify([
        owner.key, owner.revision, owner.pageId, identity, plan.raster, plan.cellPreprocessing, plan.recognition.languageHints,
      ])}
      region={region}
      pdfBytes={pdfBytes}
      plan={plan}
      isCurrent={() => {
        const session = useSessionStore.getState();
        const ocr = useOcrStore.getState();
        const current = ocr.regions.find(({ id }) => id === region.id);
        return session.documentKey === owner.key
          && session.activeRevisionId === owner.revision
          && session.pageGraph?.pages[region.pageIndex]?.pageId === owner.pageId
          && ocr.documentFingerprint === region.documentFingerprint
          && !!current && sourceIdentity(current) === identity;
      }}
    />
  );
}

function TableReview({ region, pdfBytes, plan, isCurrent }: {
  region: OcrRegion;
  pdfBytes: Uint8Array;
  plan: ReturnType<typeof planRuledTableArea>;
  isCurrent: () => boolean;
}) {
  const [review, setReview] = React.useState<{
    draft: VerifiedTableDraft;
    cropUrl: string;
    nativeSource?: VerifiedTableNativeSource;
    pageInput:OcrEnginePageInput;
  } | null>(null);
  const [running, setRunning] = React.useState(false);
  const [inserting, setInserting] = React.useState(false);
  const [outputGrid,setOutputGrid]=React.useState<OcrTableBlock|null>(null);
  const [adjusting,setAdjusting]=React.useState(false);
  const [correctedCrop,setCorrectedCrop]=React.useState<{id:string;rect:DraftRect}|null>(null);
  const [rereadResult,setRereadResult]=React.useState<VerifiedTableDraft['rows'][number][number]|null>(null);
  const [notice, setNotice] = React.useState<{ message: string; error?: boolean } | null>(null);
  const [comparePaddle, setComparePaddle] = React.useState(false);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [edits, setEdits] = React.useState(new Map<string, string>());
  const [confirmed, setConfirmed] = React.useState(new Map<string, string>());
  const active = React.useRef<AbortController | null>(null);
  const imageUrl = React.useRef<string | null>(null);

  React.useEffect(() => () => {
    active.current?.abort();
    if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
  }, []);

  const run = async () => {
    if (active.current || !isCurrent()) return;
    const controller = new AbortController();
    active.current = controller;
    setRunning(true);
    setNotice(null);
    try {
      const { pageInput } = await rasterizeOcrRegionToPageInput({
        region, pdfBytes, mimeType: 'image/png',
        ...plan.raster, suppressAnnotations: true, signal: controller.signal,
      });
      if (controller.signal.aborted || !isCurrent()) return;
      const draft = await readVerifiedTable(pageInput, controller.signal, {
        comparePaddle,
        cellPreprocessing: plan.cellPreprocessing,
        languageHints: plan.recognition.languageHints,
      });
      if (controller.signal.aborted || !isCurrent()) return;
      if (!draft) {
        setNotice({ message: 'Select one complete ruled table, including its outer borders.' });
        return;
      }
      const cropUrl = URL.createObjectURL(new Blob([pageInput.imageBytes.slice().buffer], { type: 'image/png' }));
      if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
      imageUrl.current = cropUrl;
      if (!review || gridIdentity(review.draft) !== gridIdentity(draft)) {
        setSelected(draft.rows[0]?.[0]?.id ?? null);
        setEdits(new Map());
        setConfirmed(new Map());
        setOutputGrid(null);setAdjusting(false);
      }
      const { pixelToPdfTransform, rasterWidth, rasterHeight } = pageInput;
      const nativeSource = pixelToPdfTransform && rasterWidth === draft.width && rasterHeight === draft.height
        ? { pdfBytes, pageIndex: region.pageIndex, pixelToPdfTransform, rasterWidth, rasterHeight }
        : undefined;
      setReview({ draft, cropUrl, nativeSource,pageInput });
      setCorrectedCrop(null);setRereadResult(null);
    } catch (error) {
      if (!controller.signal.aborted && isCurrent()) {
        setNotice({ error: true, message: error instanceof Error ? error.message : 'Table OCR did not finish.' });
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (isCurrent()) setRunning(false);
      }
    }
  };

  const cells = review?.draft.rows.flat() ?? [];
  const cell = cells.find(({ id }) => selected === id);
  const reviewedValue = (entry: VerifiedTableDraft['rows'][number][number]) =>
    confirmed.get(entry.id) ?? edits.get(entry.id) ?? availableTableReading(entry);
  const cellValue = cell ? reviewedValue(cell) : '';
  const insertTable = async () => {
    if(!review || inserting || running || !isCurrent())return;
    setInserting(true);
    try {
      const {element,warnings}=verifiedTableToWriter(region,review.draft,reviewedValue,review.nativeSource?.pixelToPdfTransform,outputGrid??undefined);
      const result=await insertOcrTableIntoCurrentWriter(element,isCurrent);
      if(isCurrent())setNotice({message:result.changed?'Table inserted into Writer. '+warnings.join(' '):result.reason,error:!result.changed});
    }catch(error){if(isCurrent())setNotice({message:error instanceof Error?error.message:String(error),error:true});}
    finally{setInserting(false);}
  };
  const tesseractText = cell?.tesseractText ?? cell?.text ?? '';
  const activeCrop=cell&&correctedCrop?.id===cell.id?correctedCrop.rect:undefined;
  const rereadCell=async()=>{
    if(!cell||!review||active.current||!isCurrent())return;
    const controller=new AbortController();active.current=controller;setRunning(true);setNotice(null);setRereadResult(null);
    try{
      const result=await readVerifiedTable(review.pageInput,controller.signal,{
        comparePaddle,cellPreprocessing:plan.cellPreprocessing,languageHints:plan.recognition.languageHints,
        reread:{cellId:cell.id,sourceRect:activeCrop},
      });
      if(controller.signal.aborted||!isCurrent())return;
      const candidate=result?.rows.flat().find(c=>c.id===cell.id);
      if(candidate)setRereadResult(candidate);
      else setNotice({message:'Cell reread unavailable. Existing values are unchanged.'});
    }catch(error){if(!controller.signal.aborted&&isCurrent())setNotice({message:error instanceof Error?error.message:String(error),error:true});}
    finally{if(active.current===controller){active.current=null;if(isCurrent())setRunning(false);}}
  };

  const update = (id: string, value: string) => {
    setEdits((previous) => new Map(previous).set(id, value));
    setConfirmed((previous) => {
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
  };

  return (
    <section className="document-review-surface space-y-2 rounded border border-slate-200 p-3 text-xs dark:border-slate-800" aria-label="Verified table">
      <h4 className="font-semibold">Verified table</h4>
      <p>Grid: original pixels. Cells: {plan.cellPreprocessing?.mode
        ? OCR_AREA_CLEANUP_LABELS[plan.cellPreprocessing.mode] : 'standard verification cleanup'}.</p>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={comparePaddle}
          disabled={running}
          onChange={(event) => setComparePaddle(event.currentTarget.checked)}
        />
        Compare with PaddleOCR (if installed)
      </label>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={running} onClick={() => void run()}>
          Read ruled table
        </Button>
        {running && (
          <Button size="sm" variant="secondary" onClick={() => {
            active.current?.abort();
            active.current = null;
            setRunning(false);
          }}>Cancel</Button>
        )}
      </div>
      {running && <p role="status">Reading table cells…</p>}
      {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.message}</p>}
      {review && (
        <>
          <p data-testid="ocr-table-input-receipt">Grid raster: {review.draft.width} × {review.draft.height} px.</p>
          <p role="status">{confirmed.size} of {cells.length} cells confirmed.</p>
          {review.draft.recognitionStatus === 'unavailable' && <p>Tesseract was unavailable. Enter values from the source crops.</p>}
          {review.draft.recognitionStatus === 'partial' && <p>Tesseract could only read part of the table.</p>}
          {review.draft.comparisonStatus === 'unavailable' && <p>PaddleOCR unavailable. Tesseract readings are shown.</p>}
          {review.draft.comparisonStatus === 'partial' && <p>PaddleOCR readings are available for some cells.</p>}
          <div className="overflow-x-auto">
            <table className="w-full border-collapse" aria-label="Detected table cells">
              <tbody>
                {review.draft.rows.map((row, rowIndex) => (
                  <tr key={row[0]?.id ?? rowIndex}>
                    {row.map((entry, columnIndex) => (
                      <td key={entry.id} className="border border-slate-200 dark:border-slate-800">
                        <button
                          type="button"
                          aria-label={'Row ' + (rowIndex + 1) + ', column ' + (columnIndex + 1)}
                          aria-pressed={selected === entry.id}
                          className={selected === entry.id
                            ? 'w-full min-w-11 bg-blue-100 p-2 text-left dark:bg-blue-950'
                            : 'w-full min-w-11 p-2 text-left'}
                          onClick={() => setSelected(entry.id)}
                        >
                          <span className="block whitespace-pre-wrap">{reviewedValue(entry) || '—'}</span>
                          <span className="text-[10px] text-slate-600 dark:text-slate-300">
                            {confirmed.has(entry.id) ? 'Confirmed' : 'Review'}
                          </span>
                        </button>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {cell && (
            <div className="space-y-2">
              <CellSource cropUrl={review.cropUrl} draft={review.draft} cell={cell} />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" disabled={running||inserting} onClick={()=>void rereadCell()}>Reread selected cell</Button>
                <Button size="sm" variant="secondary" disabled={running||inserting} onClick={()=>{
                  setCorrectedCrop(activeCrop?null:{id:cell.id,rect:{...cell.sourceRect}});setRereadResult(null);
                }}>{activeCrop?'Reset source crop':'Adjust source crop'}</Button>
              </div>
              {activeCrop&&<div className="space-y-1">
                <p>Correct the selected source crop in original raster pixels. Output grid dimensions and prior readings remain unchanged.</p>
                <div className="grid grid-cols-2 gap-1">
                  {(['x','y','width','height'] as const).map(key=><label key={key}>{key}
                    <input type="number" aria-label={'Source crop '+key} className="document-review-field w-full rounded border p-1"
                      disabled={running} value={activeCrop[key]} min={key==='width'?3:key==='height'?4:0}
                      onChange={event=>{const value=event.currentTarget.valueAsNumber;if(Number.isFinite(value)){
                        setCorrectedCrop({id:cell.id,rect:{...activeCrop,[key]:value}});setRereadResult(null);
                      }}}/>
                  </label>)}
                </div>
                {activeCrop.x>=0&&activeCrop.y>=0&&activeCrop.width>=3&&activeCrop.height>=4&&activeCrop.x+activeCrop.width<=review.draft.width&&activeCrop.y+activeCrop.height<=review.draft.height&&
                  <CellSource cropUrl={review.cropUrl} draft={review.draft} cell={{...cell,sourceRect:activeCrop}} label="Adjusted source cell crop"/>}
              </div>}
              {rereadResult?.id===cell.id&&<div role="group" aria-label="Selected cell reread">
                {[...new Set([rereadResult.text,rereadResult.tesseractText,...(rereadResult.alternatives??[]),rereadResult.paddleText].filter((v):v is string=>typeof v==='string'&&v.length>0))].map(value=>
                  <div key={value} className="flex flex-wrap gap-1 items-center"><span>{value}</span>
                    <Button size="sm" variant="secondary" onClick={()=>update(cell.id,value)}>Use reread value</Button>
                  </div>)}
                {!rereadResult.text&&!rereadResult.tesseractText&&!rereadResult.paddleText&&!rereadResult.alternatives?.length&&<p>No new reading. Existing value retained.</p>}
              </div>}
              {review.nativeSource && (
                <NativeTableFormulaReview key={review.cropUrl + cell.id} source={review.nativeSource}
                  cellRect={cell.sourceRect} disabled={running} isCurrent={isCurrent}
                  onApply={value => update(cell.id, value)} />
              )}
              <div className="flex flex-wrap items-center gap-2">
                <span>Tesseract: {tesseractText || 'No reading'}</span>
                {tesseractText && tesseractText !== cellValue && (
                  <Button variant="secondary" size="sm" onClick={() => update(cell.id, tesseractText)}>
                    Use Tesseract reading
                  </Button>
                )}
              </div>
              {cell.alternatives?.map((reading, index) => <p key={index}>Reread: {reading}</p>)}
              {cell.paddleText !== undefined && (
                <div className="flex flex-wrap items-center gap-2">
                  <span>PaddleOCR: {cell.paddleText || 'No reading'}</span>
                  {cell.paddleText && (
                    <Button variant="secondary" size="sm" onClick={() => update(cell.id, cell.paddleText ?? '')}>
                      Use Paddle reading
                    </Button>
                  )}
                </div>
              )}
              <label className="block">
                Cell value
                <textarea
                  className="document-review-field mt-1 w-full rounded border p-2"
                  rows={2}
                  value={cellValue}
                  onChange={(event) => update(cell.id, event.currentTarget.value)}
                />
              </label>
              <Button size="sm" disabled={confirmed.has(cell.id)} onClick={() => {
                if (isCurrent()) setConfirmed((previous) => new Map(previous).set(cell.id, cellValue));
              }}>{cellValue ? 'Confirm cell' : 'Confirm blank'}</Button>
            </div>
          )}
          <Button size="sm" variant="secondary" disabled={running||inserting} onClick={()=>{
            if(!outputGrid)setOutputGrid(createVerifiedTableOutputGrid(review.draft));
            setAdjusting(v=>!v);
          }}>{adjusting?'Hide output grid':'Adjust output grid'}</Button>
          {adjusting&&outputGrid&&<div className="space-y-1 overflow-x-auto">
            <p>Drag boundaries to adjust Writer row heights and column widths. Original OCR cell crops and values are unchanged.</p>
            <div className="relative bg-white text-slate-900" style={{width:outputGrid.rect.width,height:outputGrid.rect.height}}>
              {outputGrid.rows.flatMap(row=>row.cells.map(entry=><div key={entry.id} className="absolute overflow-hidden border border-slate-200 p-1 text-[10px]" style={{left:entry.bbox.x,top:entry.bbox.y,width:entry.bbox.width,height:entry.bbox.height}}>{reviewedValue(cells.find(c=>c.id===entry.id)!)}</div>))}
              <OcrTableGridInteractiveAdjuster table={outputGrid} scale={1} onTableUpdate={setOutputGrid} disabled={running||inserting}/>
            </div>
            <Button size="sm" variant="secondary" onClick={()=>setOutputGrid(createVerifiedTableOutputGrid(review.draft))}>Reset output grid</Button>
          </div>}
          <Button size="sm" disabled={inserting||running} onClick={()=>void insertTable()}>{inserting?'Inserting…':'Insert Table'}</Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={confirmed.size === 0}
            onClick={() => {
              if (!isCurrent()) return;
              const csv = formatVerifiedTableCsv(review.draft.rows, confirmed);
              const suffix = confirmed.size === cells.length ? '' : '-partial';
              downloadBlob(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }),
                'page-' + (region.pageIndex + 1) + '-verified-table' + suffix + '.csv');
            }}
          >Export reviewed CSV</Button>
          {confirmed.size < cells.length && <p>Unconfirmed cells export as [unresolved].</p>}
        </>
      )}
    </section>
  );
}

function CellSource({ cropUrl, draft, cell, label='Original PDF cell crop' }: {
  cropUrl: string;
  draft: VerifiedTableDraft;
  cell: VerifiedTableDraft['rows'][number][number];
  label?:string;
}) {
  const { x, y, width, height } = cell.sourceRect;
  const horizontal = draft.width === width ? 0 : x * 100 / (draft.width - width);
  const vertical = draft.height === height ? 0 : y * 100 / (draft.height - height);
  return (
    <div
      role="img"
      aria-label={label}
      className="max-w-full rounded border border-slate-300 bg-white bg-no-repeat"
      style={{
        width: Math.min(360, width, 140 * width / height),
        aspectRatio: width / height,
        backgroundImage: 'url("' + cropUrl + '")',
        backgroundSize: (draft.width / width * 100) + '% ' + (draft.height / height * 100) + '%',
        backgroundPosition: horizontal + '% ' + vertical + '%',
      }}
    />
  );
}
