/* eslint-disable react-hooks/set-state-in-effect */
import React from 'react';
import {
  Check,
  Table2,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import {OcrCellRetry} from './workflow/OcrCellRetry';
import {applyCellRetryReading} from '@/core/ocr/ocrCellRetry';
import type {TableReviewActionResult} from './workflow/saveOcrTableReviewCorrections';
import {reconcileTableReviewDraft} from '@/core/ocr/reconcileTableReviewDraft';
import type { WriterTableData } from '@/core/writer-v2/types';
import type { OcrTableBlock, OcrAffineTransform } from '@/core/ocr/types';
import {
  createOcrTableReviewModel,
  getLowConfidenceOcrTableCells,
  ocrTableReviewModelToWriterTableData,
  renameOcrTableReviewColumn,
  setOcrTableReviewHeaderMode,
  updateOcrTableReviewCellText,
  type OcrTableReviewModel,
} from '@/core/ocr/ocrTableReviewModel';

export interface OcrTableReviewPanelProps {
  tableBlock: OcrTableBlock | null;
  onAcceptTable?: (tableData: WriterTableData, model: OcrTableReviewModel) => void;
  viewportTransform?: OcrAffineTransform;
  onSaveCorrections?: (model:OcrTableReviewModel)=>TableReviewActionResult;
  onRevertCorrections?:()=>TableReviewActionResult;
  readCurrentTable?:()=>OcrTableBlock|undefined;
  focusCell?:{id:string;request:number};
  inserting?:boolean;
  directInsertion?:boolean;
  sourceRetry?:{pdfBytes:Uint8Array;documentFingerprint:string};
}

export const OcrTableReviewPanel: React.FC<OcrTableReviewPanelProps> = ({
  tableBlock,
  onAcceptTable,
  viewportTransform,
  onSaveCorrections,
  onRevertCorrections,
  readCurrentTable,focusCell,
  inserting=false,
  directInsertion=true,sourceRetry,
}) => {
  const [model, setModel] = React.useState<OcrTableReviewModel | null>(null);
  const [saveNotice,setSaveNotice]=React.useState('');
  const savedDraft=React.useRef<OcrTableReviewModel|null>(null);
  const panelRef=React.useRef<HTMLDivElement|null>(null);
  const lastFocus=React.useRef<number|undefined>(undefined);

  React.useEffect(() => {
    if (!tableBlock) {
      setModel(null);
      return;
    }

    const draft=savedDraft.current;savedDraft.current=null;
    const next=createOcrTableReviewModel(tableBlock,{useFirstRowAsHeader:true,viewportTransform});
    // Saving physical source cells must not erase local-only edits to newly
    // created slots or the user's chosen presentation of the same table.
    setModel(reconcileTableReviewDraft(draft,next));
  }, [tableBlock, viewportTransform]);

  React.useEffect(()=>{
    if(!focusCell||lastFocus.current===focusCell.request||!panelRef.current)return;
    const elements=Array.from(panelRef.current.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('[data-source-cell-id]')).filter(el=>el.dataset.sourceCellId===focusCell.id);
    if(elements.length!==1)return;
    lastFocus.current=focusCell.request;
    elements[0].focus({preventScroll:true});elements[0].scrollIntoView?.({block:'nearest',inline:'nearest'});
  },[focusCell,model]);
  const discardDraft=()=>{
    const latest=readCurrentTable?readCurrentTable():tableBlock;
    if(!latest){setSaveNotice('Current source table unavailable. Local edits retained for review.');return;}
    savedDraft.current=null;
    setModel(createOcrTableReviewModel(latest,{useFirstRowAsHeader:true,viewportTransform}));
    setSaveNotice('Unsaved table edits discarded. Saved source corrections retained.');
  };

  if (!tableBlock || !model) {
    return (
      <div
        className="rounded border border-slate-200 bg-white p-3 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400"
        data-testid="ocr-table-review-empty"
      >
        No OCR table selected for review.
      </div>
    );
  }

  const lowConfidenceCells = getLowConfidenceOcrTableCells(model);

  const acceptTable = () => {
    onAcceptTable?.(
      ocrTableReviewModelToWriterTableData(model),
      model,
    );
  };

  return (
    <div
      className="rounded border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-950"
      ref={panelRef}
      data-testid="ocr-table-review-panel"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Table2 className="h-4 w-4 text-blue-600" />
          <div>
            <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
              OCR Table Review
            </h4>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Correct cells if needed, or insert the current table as editable Writer content.
            </p>
          </div>
        </div>

        <span
          className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-100"
          data-testid="ocr-table-low-confidence-count"
        >
          {lowConfidenceCells.length} low
        </span>
      </div>

      {tableBlock.readingWarnings?.length ? <details className="mb-2 rounded border border-amber-300 px-2 py-1 text-[11px] text-amber-900 dark:border-amber-800 dark:text-amber-200">
        <summary className="cursor-pointer">Source reading notices ({tableBlock.readingWarnings.length})</summary>
        {tableBlock.readingWarnings.map((notice,index)=><p className="mt-1" key={index}>{notice}</p>)}
      </details> : null}

      <label className="mb-2 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
        <input
          type="checkbox"
          checked={model.hasHeaderRow}
          data-testid="ocr-table-has-header"
          onChange={(event) => {
            const checked = event.currentTarget.checked;
            setModel((current) =>
              current
                ? setOcrTableReviewHeaderMode(
                    current,
                    checked,
                  )
                : current,
            );
          }}
        />
        Use column labels as table header
      </label>

      <div className="max-h-72 overflow-auto rounded border border-slate-200 dark:border-slate-800">
        <table className="w-full min-w-[420px] border-collapse text-xs">
          <thead>
            <tr>
              {model.columns.map((column, columnIndex) => (
                <th
                  key={column.id}
                  className="border-b border-r border-slate-200 bg-slate-50 p-1 text-left font-medium dark:border-slate-800 dark:bg-slate-900"
                >
                  <input
                    className="w-full rounded border border-slate-300 bg-white px-1 py-0.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    value={column.label}
                    data-testid="ocr-table-column-label"
                    data-source-cell-id={column.sourceCellId}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setModel((current) =>
                        current
                          ? renameOcrTableReviewColumn(current, {
                              columnIndex,
                              label: value,
                            })
                          : current,
                      );
                    }}
                  />
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {model.rows.map((row) => (
              <tr key={row.id}>
                {row.cells.map((cell) => {
                  if(cell.mergedInto)return null;
                  const lowConfidence = cell.confidence < 0.7;

                  return (
                    <td
                      key={cell.id}
                      rowSpan={cell.rowSpan??1} colSpan={cell.colSpan??1}
                      className={[
                        'border-b border-r p-1 align-top dark:border-slate-800',
                        lowConfidence
                          ? 'bg-amber-50 dark:bg-amber-950/30'
                          : 'bg-white dark:bg-slate-950',
                      ].join(' ')}
                      data-testid="ocr-table-cell"
                      data-low-confidence={lowConfidence ? 'true' : 'false'}
                    >
                      <textarea
                        className="min-h-12 w-full resize-y rounded border border-slate-300 bg-white px-1 py-0.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                        value={cell.text}
                        data-testid="ocr-table-cell-input"
                        data-source-cell-id={cell.sourceCellId}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setModel((current) =>
                            current
                              ? updateOcrTableReviewCellText(current, {
                                  rowIndex: cell.rowIndex,
                                  columnIndex: cell.columnIndex,
                                  text: value,
                                })
                              : current,
                          );
                        }}
                      />

                      <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                        <span>
                          {Math.round(cell.confidence * 100)}%
                        </span>
                        {cell.edited ? (
                          <span className="font-medium text-blue-600">
                            edited
                          </span>
                        ) : null}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {sourceRetry&&<OcrCellRetry table={tableBlock} {...sourceRetry} onUse={(id,text)=>setModel(current=>current?applyCellRetryReading(current,tableBlock.id,id,text):current)}/>}
      <div className="mt-3 min-w-0 space-y-2" data-testid="ocr-table-review-actions">
        <div className="text-[11px] text-slate-500">
          {model.rows.length} rows × {model.columns.length} columns
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-2">
          {onSaveCorrections&&<Button type="button" variant="secondary" size="sm" className="h-auto min-h-8 w-full min-w-0 whitespace-normal break-words px-2 py-2 text-center leading-snug" disabled={inserting}
            onClick={()=>{const result=onSaveCorrections(model);if(result.table){const rebased=reconcileTableReviewDraft(model,createOcrTableReviewModel(result.table,{useFirstRowAsHeader:true,viewportTransform}));savedDraft.current=rebased;setModel(rebased);}setSaveNotice(result.notice);}}>Save corrections</Button>}
          {onSaveCorrections&&<Button type="button" variant="secondary" size="sm" className="h-auto min-h-8 w-full min-w-0 whitespace-normal break-words px-2 py-2 text-center leading-snug" disabled={inserting} onClick={discardDraft}>Discard unsaved edits</Button>}
          <Button
            type="button"
            size="sm"
            className="h-auto min-h-8 w-full min-w-0 whitespace-normal break-words px-2 py-2 text-center leading-snug"
            onClick={acceptTable}
            disabled={inserting}
            data-testid="ocr-table-accept"
          >
            <Check className="mr-1 h-3.5 w-3.5 shrink-0" />
            {inserting?'Inserting…':directInsertion?'Insert Table':'Use table'}
          </Button>
        </div>
        {onRevertCorrections&&<div className="min-w-0 border-t border-slate-200 pt-2 dark:border-slate-700">
          <Button type="button" variant="destructive" size="sm" className="h-auto min-h-8 w-full min-w-0 whitespace-normal break-words px-2 py-2 text-center leading-snug" disabled={inserting} onClick={()=>{savedDraft.current=null;const result=onRevertCorrections();if(result.table)setModel(createOcrTableReviewModel(result.table,{useFirstRowAsHeader:true,viewportTransform}));setSaveNotice(result.notice);}}>Revert saved table corrections</Button>
        </div>}
      </div>
      {saveNotice&&<p role="status" className="text-xs">{saveNotice}</p>}
    </div>
  );
};
