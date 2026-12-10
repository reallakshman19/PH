import { explicitSelectBoxTable } from '@/core/select-box-copy/tableReconstruction';
import React from 'react';
import type { SelectBoxInsertMode } from '@/core/select-box-copy/selectBoxCopyMode';
import {
  canUseTableMode,
  summarizeSelectBoxCopyResult,
} from '@/core/select-box-copy/selectBoxCopyMode';
import type {
  SelectBoxCopyResult,
  SelectBoxTableResult,
} from '@/core/select-box-copy/types';
import type { SelectBoxCopyMode } from '@/core/select-box-copy/clipboardWriter';
import {
  addTableDraftColumn,
  addTableDraftRow,
  createTableDraftFromResult,
  removeTableDraftColumn,
  removeTableDraftRow,
  tableDraftToResult,
  updateTableDraftCell,
  type SelectBoxTableDraft,
} from '@/core/select-box-copy/tableDraft';

export interface SelectBoxCopyResultPanelProps {
  result: SelectBoxCopyResult;
  onCopy: (mode: SelectBoxCopyMode, result: SelectBoxCopyResult) => void;
  onCopyImage: (result: SelectBoxCopyResult) => void;
  onInsertWriter: (
    mode: SelectBoxInsertMode,
    result: SelectBoxCopyResult,
  ) => void;
  onClose: () => void;
}

export const SelectBoxCopyResultPanel: React.FC<SelectBoxCopyResultPanelProps> = ({
  result: sourceResult,
  onCopy,
  onCopyImage,
  onInsertWriter,
  onClose,
}) => {
  const [showPreview, setShowPreview] = React.useState(false);
  const [choice,setChoice]=React.useState<{source:SelectBoxCopyResult;index:number}|null>(null);
  const selected=choice?.source===sourceResult?choice.index:0;
  const result=React.useMemo(()=>sourceResult.tables?.[selected]?{...sourceResult,table:sourceResult.tables[selected]}:sourceResult,[sourceResult,selected]);
  const resultKey = React.useMemo(
    () =>
      JSON.stringify({
        plainText: result.plainText,
        table: result.table ?? null,
      }),
    [result],
  );
  const baseTableDraft = React.useMemo(
    () => (result.table ? createTableDraftFromResult(result.table) : null),
    [result],
  );
  const [draftState, setDraftState] = React.useState<{
    key: string;
    insertMode: SelectBoxInsertMode;
    tableDraft: SelectBoxTableDraft | null;
  } | null>(null);
  const insertMode =
    draftState?.key === resultKey ? draftState.insertMode : 'auto';
  const tableDraft =
    draftState?.key === resultKey ? draftState.tableDraft : baseTableDraft;

  const effectiveResult = React.useMemo(() => {
    if (!tableDraft) return result;

    const table: SelectBoxTableResult = tableDraftToResult(tableDraft);

    return {
      ...result,
      table,
      plainText: insertMode === 'table' ? table.tsv : result.plainText,
    };
  }, [insertMode, result, tableDraft]);

  const summary = summarizeSelectBoxCopyResult(effectiveResult);
  const canTable = canUseTableMode(effectiveResult) && !effectiveResult.partialTextItems;
  const canText = !!effectiveResult.plainText.trim() && !effectiveResult.partialTextItems;

  return (
    <div
      data-select-box-copy-ux-panel="true"
      className="document-review-surface"
      aria-label="Select Box Copy result inspector"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        gap: 8,
        width: 'min(760px, calc(100vw - 24px))',
        minWidth: 0,
        maxHeight: 'min(80vh, 640px)',
        overflow: 'auto',
        padding: 8,
        borderRadius: 8,
        border: '1px solid var(--writer-text-muted)',
        boxShadow: '0 12px 32px rgba(15, 23, 42, 0.22)',
        pointerEvents: 'auto',
        fontSize: 12,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <div>
          <strong>Select Box Copy</strong>
          <div className="document-review-muted">{summary.message}</div>
          {result.table?.sourceWarning&&<div role="status">{result.table.sourceWarning}</div>}
        </div>
        <ConfidenceBadge
          confidence={summary.tableConfidence}
          label={summary.confidenceLabel}
        />
      </div>

      {sourceResult.tables&&sourceResult.tables.length>1&&<label>Detected tables ({sourceResult.tables.length}) <select className="document-review-field" aria-label="Detected table" value={selected} onChange={e=>{setChoice({source:sourceResult,index:Number(e.target.value)});setDraftState(null);}}>{sourceResult.tables.map((t,i)=><option key={t.sourceId??i} value={i}>Table {i+1} — {t.tableData.rows.length} × {t.tableData.columns.length}</option>)}</select></label>}
      <div
        data-select-box-copy-inspector="true"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 6,
          color: 'var(--writer-text-secondary)',
        }}
      >
        <Metric label="Items" value={summary.itemCount} />
        <Metric label="Rows" value={summary.rowCount} />
        <Metric label="Text" value={summary.plainTextLength} />
        <Metric label="Recommended" value={summary.recommendedMode} />
      </div>

      <div
        role="radiogroup"
        aria-label="Select Box Copy insert mode"
        style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}
      >
        {(['auto', 'text', 'table', 'image'] as const).map((mode) => (
          <label
            key={mode}
            style={{
              display: 'flex',
              gap: 4,
              alignItems: 'center',
              opacity: (mode === 'table' && result.partialTextItems) || (mode === 'text' && !canText) ? 0.55 : 1,
            }}
          >
            <input
              type="radio"
              name="select-box-copy-mode"
              value={mode}
              checked={insertMode === mode}
              disabled={(mode === 'table' && !!result.partialTextItems) || (mode === 'text' && !canText)}
              onChange={() =>
                setDraftState({
                  key: resultKey,
                  insertMode: mode,
                  tableDraft: mode==='table' && !tableDraft ? createTableDraftFromResult(explicitSelectBoxTable(result)) : tableDraft,
                })
              }
            />
            {mode}
          </label>
        ))}
      </div>

      {effectiveResult.plainText.trim() ? (
        <pre
          data-select-box-copy-text-preview="true"
          className="document-review-field"
          style={{
            maxHeight: 90,
            margin: 0,
            padding: 8,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            background: 'var(--writer-surface-subtle)',
            border: '1px solid var(--writer-text-muted)',
            borderRadius: 6,
          }}
        >
          {effectiveResult.plainText}
        </pre>
      ) : (
        <div
          data-select-box-copy-empty-text="true"
          className="document-review-status" data-tone="warning"
          style={{
            padding: 8,
            borderRadius: 6,
            border: '1px solid currentColor',
          }}
        >
          No native text was found. Use image mode for exact visual copy, OCR Area for recognition, or table mode for an editable blank.
        </div>
      )}

      {canTable ? (
        <div>
          <button
            type="button"
            onClick={() => setShowPreview((value) => !value)}
            className="document-review-button" style={secondaryButton}
          >
            {showPreview ? 'Hide Table Preview' : 'Show Table Preview'}
          </button>

          {showPreview && tableDraft ? (
            <TableDraftPreview
              draft={tableDraft}
              onChange={(nextDraft) =>
                setDraftState({
                  key: resultKey,
                  insertMode,
                  tableDraft: nextDraft,
                })
              }
            />
          ) : null}
        </div>
      ) : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        <PanelButton
          label="Copy Text"
          onClick={() => onCopy('plain', effectiveResult)}
          disabled={!canText}
        />
        <PanelButton
          label="Copy Formatted"
          onClick={() => onCopy('formatted', effectiveResult)}
          disabled={!canText}
        />
        <PanelButton
          label="Copy Table"
          onClick={() => onCopy('table', effectiveResult)}
          disabled={!canTable}
        />
        <PanelButton
          label="Copy Image"
          onClick={() => onCopyImage(effectiveResult)}
        />
        <PanelButton
          label="Insert Writer"
          onClick={() => onInsertWriter(insertMode, effectiveResult)}
          disabled={(insertMode === 'text' && !canText) || (insertMode === 'table' && !canTable)}
        />
        <PanelButton
          label="Close"
          onClick={onClose}
        />
      </div>
    </div>
  );
};

function ConfidenceBadge({
  confidence,
  label,
}: {
  confidence: number | null;
  label: string;
}): React.JSX.Element {
  const percent = confidence === null ? 'No table' : `${Math.round(confidence * 100)}%`;

  return (
    <span
      data-select-box-copy-confidence-badge="true"
      className="document-review-status" data-tone={label === 'high' ? 'success' : label === 'medium' ? 'warning' : label === 'low' ? 'danger' : 'neutral'}
      style={{
        alignSelf: 'start',
        padding: '3px 8px',
        borderRadius: 999,
        fontWeight: 600,
      }}
    >
      {percent}
    </span>
  );
}

function Metric({
  label,
  value,
}: {
  label: string;
  value: string | number;
}): React.JSX.Element {
  return (
    <span style={{
      padding: '2px 6px',
      borderRadius: 999,
      background: 'var(--writer-surface-muted)',
    }}>
      {label}: {value}
    </span>
  );
}

function TableDraftPreview({
  draft,
  onChange,
}: {
  draft: SelectBoxTableDraft;
  onChange: (draft: SelectBoxTableDraft) => void;
}): React.JSX.Element {
  return (
    <div
      data-select-box-copy-table-preview="true"
      style={{
        marginTop: 8,
        display: 'grid',
        gap: 6,
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', gap: 4 }}>
        <button
          type="button"
          className="document-review-button" style={secondaryButton}
          onClick={() => onChange(addTableDraftRow(draft))}
        >
          Add Row
        </button>
        <button
          type="button"
          className="document-review-button" style={secondaryButton}
          onClick={() => onChange(addTableDraftColumn(draft))}
        >
          Add Column
        </button>
      </div>

      <div style={{ maxHeight: 180, overflow: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <tbody>
            {draft.tableData.rows.map((row, rowIndex) => (
              <tr key={row.id}>
                {row.cells.map((cell, cellIndex) => (
                  <td
                    key={cell.id}
                    style={{
                      border: '1px solid var(--writer-text-muted)',
                      padding: 2,
                    }}
                  >
                    <input
                      className="document-review-field"
                      aria-label={`Table cell ${rowIndex + 1}-${cellIndex + 1}`}
                      value={cell.text}
                      onChange={(event) => onChange(
                        updateTableDraftCell(
                          draft,
                          rowIndex,
                          cellIndex,
                          event.currentTarget.value,
                        ),
                      )}
                      style={{
                        width: '100%',
                        minWidth: 70,
                        border: 0,
                        fontSize: 12,
                      }}
                    />
                  </td>
                ))}
                <td style={{ paddingLeft: 4 }}>
                  <button
                    type="button"
                    className="document-review-button" style={miniButton}
                    onClick={() => onChange(removeTableDraftRow(draft, rowIndex))}
                  >
                    −R
                  </button>
                </td>
              </tr>
            ))}
            <tr>
              {draft.tableData.columns.map((column, columnIndex) => (
                <td key={column.id} style={{ paddingTop: 4 }}>
                  <button
                    type="button"
                    className="document-review-button" style={miniButton}
                    onClick={() => onChange(removeTableDraftColumn(draft, columnIndex))}
                  >
                    −C{columnIndex + 1}
                  </button>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PanelButton({
  label,
  disabled = false,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="document-review-button"
      disabled={disabled}
      onClick={onClick}
      style={{
        height: 28,
        padding: '0 8px',
        fontSize: 12,
        borderRadius: 5,
        border: '1px solid var(--writer-text-muted)',
        cursor: disabled ? 'not-allowed' : 'pointer',
      }}
    >
      {label}
    </button>
  );
}

const secondaryButton: React.CSSProperties = {
  height: 26,
  padding: '0 8px',
  fontSize: 12,
  borderRadius: 5,
  border: '1px solid var(--writer-text-muted)',
  cursor: 'pointer',
};

const miniButton: React.CSSProperties = {
  height: 22,
  padding: '0 5px',
  fontSize: 11,
  borderRadius: 4,
  border: '1px solid var(--writer-text-muted)',
  cursor: 'pointer',
};
