import React, { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { usePipingTableStore } from '@/core/pipeline-geometry/table-store/pipingTableStore';
import type { TableKind } from '@/core/pipeline-geometry/table-store/types';
import { Check, Pencil, Plus, Upload, RotateCcw, Save } from 'lucide-react';
import {
  STANDARD_ASME_PIPE_SPECS,
  type ComponentType,
  type RestraintType,
} from '@/core/pipeline-geometry/types';

export interface PipingTableGridProps {
  onApplyToSheet: () => void;
  onResetFromSheet: () => void;
  selectedNode: number | null;
  onSelectNode: (nodeNumber: number | null) => void;
  onAddBranchClick?: () => void;
}

export const PipingTableGrid: React.FC<PipingTableGridProps> = ({
  onApplyToSheet,
  onResetFromSheet,
  selectedNode,
  onSelectNode,
  onAddBranchClick,
}) => {
  const {
    activeTableTab,
    setActiveTableTab,
    coordinateRows,
    branchRows,
    restraintRows,
    weightRows,
    dtxrRows,
    dirtyCells,
    updateCoordinateRow,
    updateRestraintRow,
    updateWeightRow,
    updateBranchRow,
    updateDtxrRow,
    pasteTsvToTable,
  } = usePipingTableStore(
    useShallow((state) => ({
      activeTableTab: state.activeTableTab,
      setActiveTableTab: state.setActiveTableTab,
      coordinateRows: state.coordinateRows,
      branchRows: state.branchRows,
      restraintRows: state.restraintRows,
      weightRows: state.weightRows,
      dtxrRows: state.dtxrRows,
      dirtyCells: state.dirtyCells,
      updateCoordinateRow: state.updateCoordinateRow,
      updateRestraintRow: state.updateRestraintRow,
      updateWeightRow: state.updateWeightRow,
      updateBranchRow: state.updateBranchRow,
      updateDtxrRow: state.updateDtxrRow,
      pasteTsvToTable: state.pasteTsvToTable,
    })),
  );

  const [editingCell, setEditingCell] = useState<{
    table: TableKind;
    nodeNumber: number;
    field: string;
    value: string;
  } | null>(null);

  const [expandedBranchNode, setExpandedBranchNode] = useState<number | null>(null);
  const [pasteSuccess, setPasteSuccess] = useState(false);

  const dirtyCount = Object.keys(dirtyCells).length;

  const handleStartEdit = (table: TableKind, nodeNumber: number, field: string, currentValue: unknown) => {
    setEditingCell({
      table,
      nodeNumber,
      field,
      value: String(currentValue ?? ''),
    });
  };

  const handleCommitEdit = () => {
    if (!editingCell) return;
    const { table, nodeNumber, field, value } = editingCell;

    if (table === 'coordinates') {
      const numFields = ['x', 'y', 'z', 'lengthToNextMm'];
      const parsedVal = numFields.includes(field) ? Number(value) : value;
      updateCoordinateRow(nodeNumber, { [field]: parsedVal });
    } else if (table === 'restraints') {
      updateRestraintRow(nodeNumber, { [field]: value as RestraintType });
    } else if (table === 'weights') {
      const parsedVal = field === 'weight' ? Number(value) : value;
      updateWeightRow(nodeNumber, { [field]: parsedVal as ComponentType });
    } else if (table === 'branches') {
      const numFields = ['boreMm', 'outerDiameterMm', 'wallThickness', 'p1', 't1', 't2', 't3', 'fluidDensity'];
      if (numFields.includes(field)) {
        const trimmed = value.trim();
        if (!trimmed && (field === 't2' || field === 't3' || field === 'fluidDensity' || field === 'outerDiameterMm')) {
          updateBranchRow(nodeNumber, { [field]: undefined });
        } else {
          const parsedVal = Number(trimmed);
          if (Number.isFinite(parsedVal)) {
            if (field === 'boreMm') {
              const nps = Object.values(STANDARD_ASME_PIPE_SPECS).find((s) => Math.abs(s.dnMm - parsedVal) < 0.5);
              updateBranchRow(nodeNumber, {
                boreMm: parsedVal,
                outerDiameterMm: nps ? nps.outerDiameterMm : undefined,
                ...(nps ? { wallThickness: nps.wallThicknessStdMm } : {}),
              });
            } else {
              updateBranchRow(nodeNumber, { [field]: parsedVal });
            }
          }
        }
      } else {
        updateBranchRow(nodeNumber, { [field]: value });
      }
    } else if (table === 'dtxr') {
      updateDtxrRow(nodeNumber, { [field]: value });
    }

    setEditingCell(null);
    // Trigger reverse sync to sheet
    onApplyToSheet();
  };

  const handlePasteClipboard = async () => {
    try {
      if (navigator?.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text && text.trim().length > 0) {
          const success = pasteTsvToTable(activeTableTab, text);
          if (success) {
            setPasteSuccess(true);
            setTimeout(() => setPasteSuccess(false), 2000);
            onApplyToSheet();
          }
        }
      }
    } catch {
      // Fallback
    }
  };

  const isCellDirty = (table: TableKind, nodeNumber: number, field: string) => {
    return !!dirtyCells[`${table}:${nodeNumber}:${field}`];
  };

  return (
    <div data-testid="piping-table-grid" className="space-y-2">
      {/* 5-Table Sub-Tab Selector & Toolbar */}
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-1 text-[11px]">
        <div className="flex items-center gap-1 overflow-x-auto">
          <button
            type="button"
            data-testid="tab-coords"
            onClick={() => setActiveTableTab('coordinates')}
            className={`px-2 py-1 rounded-t whitespace-nowrap font-medium transition-colors ${
              activeTableTab === 'coordinates'
                ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border-b-2 border-purple-600'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
            }`}
          >
            Coords ({coordinateRows.length})
          </button>
          <button
            type="button"
            data-testid="tab-branches"
            onClick={() => setActiveTableTab('branches')}
            className={`px-2 py-1 rounded-t whitespace-nowrap font-medium transition-colors ${
              activeTableTab === 'branches'
                ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border-b-2 border-purple-600'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
            }`}
          >
            Branches ({branchRows.length})
          </button>
          <button
            type="button"
            data-testid="tab-supports"
            onClick={() => setActiveTableTab('restraints')}
            className={`px-2 py-1 rounded-t whitespace-nowrap font-medium transition-colors ${
              activeTableTab === 'restraints'
                ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border-b-2 border-purple-600'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
            }`}
          >
            Supports ({restraintRows.length})
          </button>
          <button
            type="button"
            data-testid="tab-valves"
            onClick={() => setActiveTableTab('weights')}
            className={`px-2 py-1 rounded-t whitespace-nowrap font-medium transition-colors ${
              activeTableTab === 'weights'
                ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border-b-2 border-purple-600'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
            }`}
          >
            Valves ({weightRows.length})
          </button>
          <button
            type="button"
            data-testid="tab-nozzles"
            onClick={() => setActiveTableTab('dtxr')}
            className={`px-2 py-1 rounded-t whitespace-nowrap font-medium transition-colors ${
              activeTableTab === 'dtxr'
                ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border-b-2 border-purple-600'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
            }`}
          >
            Nozzles ({dtxrRows.length})
          </button>
        </div>

        {/* Action Buttons: + Add Branch, Paste TSV, Apply to Sheet, Reset */}
        <div className="flex items-center gap-1 shrink-0">
          {activeTableTab === 'branches' && onAddBranchClick && (
            <button
              type="button"
              data-testid="add-branch-btn"
              onClick={onAddBranchClick}
              className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800 hover:bg-purple-100"
              title="Create or assign a new piping branch"
            >
              <Plus className="w-3 h-3" />
              <span>Add</span>
            </button>
          )}
          <button
            type="button"
            data-testid="paste-tsv-btn"
            onClick={handlePasteClipboard}
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors ${
              pasteSuccess
                ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
            }`}
            title="Paste TSV rows from clipboard into active table"
          >
            {pasteSuccess ? <Check className="w-3 h-3 text-emerald-600" /> : <Upload className="w-3 h-3" />}
            <span>{pasteSuccess ? 'Pasted!' : 'Paste'}</span>
          </button>

          {dirtyCount > 0 && (
            <>
              <button
                type="button"
                data-testid="apply-to-sheet-btn"
                onClick={onApplyToSheet}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800"
                title="Apply table edits to Canvas/MTO geometry only"
              >
                <Save className="w-3 h-3" />
                <span>Apply ({dirtyCount})</span>
              </button>
              <button
                type="button"
                data-testid="reset-from-sheet-btn"
                onClick={onResetFromSheet}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-slate-500 hover:text-slate-700"
                title="Discard uncommitted table edits and reload the geometry"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Tab Content Tables with Inline Cell Editing */}
      <div className="max-h-48 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-950 font-mono text-[10.5px]">
        {activeTableTab === 'coordinates' && (
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 sticky top-0 z-10">
              <tr>
                <th className="px-2 py-1">Node</th>
                <th className="px-2 py-1">X (East)</th>
                <th className="px-2 py-1">Y (North)</th>
                <th className="px-2 py-1">Z (Elev)</th>
                <th className="px-2 py-1">Length</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
              {coordinateRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-3 text-center text-slate-400 italic">No coordinates drafted</td>
                </tr>
              ) : (
                coordinateRows.map((r, i) => {
                  const isSelected = selectedNode === r.nodeNumber;
                  const isXEditing = editingCell?.nodeNumber === r.nodeNumber && editingCell?.field === 'x';
                  const isYEditing = editingCell?.nodeNumber === r.nodeNumber && editingCell?.field === 'y';
                  const isZEditing = editingCell?.nodeNumber === r.nodeNumber && editingCell?.field === 'z';

                  return (
                    <tr
                      key={`${r.nodeNumber}-${i}`}
                      ref={(el) => {
                        if (isSelected && el) {
                          el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
                        }
                      }}
                      onClick={() => onSelectNode(r.nodeNumber)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-cyan-100 dark:bg-cyan-950/70 border-l-4 border-cyan-500 font-semibold text-cyan-900 dark:text-cyan-200'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-900'
                      }`}
                    >
                      <td className="px-2 py-0.5 font-bold text-blue-600 dark:text-blue-400">
                        {r.nodeNumber}
                      </td>

                      {/* X Cell */}
                      <td
                        className={`px-2 py-0.5 ${isCellDirty('coordinates', r.nodeNumber, 'x') ? 'text-amber-600 font-bold' : ''}`}
                        onDoubleClick={() => handleStartEdit('coordinates', r.nodeNumber, 'x', r.x)}
                      >
                        {isXEditing ? (
                          <input
                            type="number"
                            autoFocus
                            value={editingCell.value}
                            onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                            onBlur={handleCommitEdit}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleCommitEdit();
                              if (e.key === 'Escape') setEditingCell(null);
                            }}
                            className="w-16 px-1 py-0.2 text-xs border rounded bg-white dark:bg-slate-800"
                          />
                        ) : (
                          <span>{r.x.toLocaleString()}</span>
                        )}
                      </td>

                      {/* Y Cell */}
                      <td
                        className={`px-2 py-0.5 ${isCellDirty('coordinates', r.nodeNumber, 'y') ? 'text-amber-600 font-bold' : ''}`}
                        onDoubleClick={() => handleStartEdit('coordinates', r.nodeNumber, 'y', r.y)}
                      >
                        {isYEditing ? (
                          <input
                            type="number"
                            autoFocus
                            value={editingCell.value}
                            onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                            onBlur={handleCommitEdit}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleCommitEdit();
                              if (e.key === 'Escape') setEditingCell(null);
                            }}
                            className="w-16 px-1 py-0.2 text-xs border rounded bg-white dark:bg-slate-800"
                          />
                        ) : (
                          <span>{r.y.toLocaleString()}</span>
                        )}
                      </td>

                      {/* Z Cell */}
                      <td
                        className={`px-2 py-0.5 text-emerald-600 dark:text-emerald-400 ${
                          isCellDirty('coordinates', r.nodeNumber, 'z') ? 'text-amber-600 font-bold' : ''
                        }`}
                        onDoubleClick={() => handleStartEdit('coordinates', r.nodeNumber, 'z', r.z)}
                      >
                        {isZEditing ? (
                          <input
                            type="number"
                            autoFocus
                            value={editingCell.value}
                            onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                            onBlur={handleCommitEdit}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleCommitEdit();
                              if (e.key === 'Escape') setEditingCell(null);
                            }}
                            className="w-16 px-1 py-0.2 text-xs border rounded bg-white dark:bg-slate-800"
                          />
                        ) : (
                          <span>{r.z.toLocaleString()}</span>
                        )}
                      </td>

                      {/* Length */}
                      <td className="px-2 py-0.5 text-slate-400">
                        {r.lengthToNextMm ? `${r.lengthToNextMm.toLocaleString()} mm` : '-'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {activeTableTab === 'branches' && (
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 sticky top-0 z-10">
              <tr>
                <th className="px-2 py-1">Branch</th>
                <th className="px-2 py-1">Node</th>
                <th className="px-2 py-1">Bore</th>
                <th className="px-2 py-1">Wall</th>
                <th className="px-2 py-1">P1 / T1</th>
                <th className="px-1 py-1 text-right">Edit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
              {branchRows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-3 text-center text-slate-400 italic">No branch data</td>
                </tr>
              ) : (
                branchRows.map((r, i) => {
                  const isSelected = selectedNode === r.nodeNumber;
                  const isBranchNameEditing = editingCell?.table === 'branches' && editingCell?.nodeNumber === r.nodeNumber && editingCell?.field === 'branchName';
                  const isBoreEditing = editingCell?.table === 'branches' && editingCell?.nodeNumber === r.nodeNumber && editingCell?.field === 'boreMm';
                  const isWallEditing = editingCell?.table === 'branches' && editingCell?.nodeNumber === r.nodeNumber && editingCell?.field === 'wallThickness';
                  const isP1Editing = editingCell?.table === 'branches' && editingCell?.nodeNumber === r.nodeNumber && editingCell?.field === 'p1';
                  const isT1Editing = editingCell?.table === 'branches' && editingCell?.nodeNumber === r.nodeNumber && editingCell?.field === 't1';
                  const isExpanded = expandedBranchNode === r.nodeNumber;

                  return (
                    <React.Fragment key={`${r.branchName}-${r.nodeNumber}-${i}`}>
                      <tr
                        ref={(el) => {
                          if (isSelected && el) el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
                        }}
                        onClick={() => onSelectNode(r.nodeNumber)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-cyan-100 dark:bg-cyan-950/70 border-l-4 border-cyan-500 font-semibold text-cyan-900 dark:text-cyan-200'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-900'
                        }`}
                      >
                        {/* Branch Name Cell */}
                        <td
                          className={`px-2 py-0.5 truncate max-w-[90px] ${isCellDirty('branches', r.nodeNumber, 'branchName') ? 'text-amber-600 font-bold' : ''}`}
                          title={`${r.branchName} (double-click to edit)`}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleStartEdit('branches', r.nodeNumber, 'branchName', r.branchName);
                          }}
                        >
                          {isBranchNameEditing ? (
                            <input
                              type="text"
                              autoFocus
                              data-testid={`branch-edit-branchName-${r.nodeNumber}`}
                              value={editingCell.value}
                              onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                              onBlur={handleCommitEdit}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleCommitEdit();
                                if (e.key === 'Escape') setEditingCell(null);
                              }}
                              className="w-24 px-1 py-0.5 text-xs border rounded bg-white dark:bg-slate-800"
                            />
                          ) : (
                            <span>{r.branchName}</span>
                          )}
                        </td>

                        <td className="px-2 py-0.5 font-bold text-blue-600">{r.nodeNumber}</td>

                        {/* Bore Cell */}
                        <td
                          className={`px-2 py-0.5 ${isCellDirty('branches', r.nodeNumber, 'boreMm') ? 'text-amber-600 font-bold' : ''}`}
                          title="Double-click to edit Bore (mm)"
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleStartEdit('branches', r.nodeNumber, 'boreMm', r.boreMm);
                          }}
                        >
                          {isBoreEditing ? (
                            <input
                              type="number"
                              autoFocus
                              data-testid={`branch-edit-boreMm-${r.nodeNumber}`}
                              value={editingCell.value}
                              onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                              onBlur={handleCommitEdit}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleCommitEdit();
                                if (e.key === 'Escape') setEditingCell(null);
                              }}
                              className="w-16 px-1 py-0.5 text-xs border rounded bg-white dark:bg-slate-800"
                            />
                          ) : (
                            <span>{r.boreMm} mm</span>
                          )}
                        </td>

                        {/* Wall Thickness Cell */}
                        <td
                          className={`px-2 py-0.5 ${isCellDirty('branches', r.nodeNumber, 'wallThickness') ? 'text-amber-600 font-bold' : ''}`}
                          title="Double-click to edit Wall Thickness (mm)"
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleStartEdit('branches', r.nodeNumber, 'wallThickness', r.wallThickness);
                          }}
                        >
                          {isWallEditing ? (
                            <input
                              type="number"
                              step="0.01"
                              autoFocus
                              data-testid={`branch-edit-wallThickness-${r.nodeNumber}`}
                              value={editingCell.value}
                              onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                              onBlur={handleCommitEdit}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleCommitEdit();
                                if (e.key === 'Escape') setEditingCell(null);
                              }}
                              className="w-14 px-1 py-0.5 text-xs border rounded bg-white dark:bg-slate-800"
                            />
                          ) : (
                            <span>{r.wallThickness} mm</span>
                          )}
                        </td>

                        {/* P1 / T1 Cell */}
                        <td className="px-2 py-0.5 whitespace-nowrap">
                          {isP1Editing ? (
                            <input
                              type="number"
                              step="0.1"
                              autoFocus
                              data-testid={`branch-edit-p1-${r.nodeNumber}`}
                              value={editingCell.value}
                              onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                              onBlur={handleCommitEdit}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleCommitEdit();
                                if (e.key === 'Escape') setEditingCell(null);
                              }}
                              className="w-12 px-1 py-0.5 text-xs border rounded bg-white dark:bg-slate-800"
                            />
                          ) : (
                            <span
                              className={isCellDirty('branches', r.nodeNumber, 'p1') ? 'text-amber-600 font-bold' : ''}
                              title="Double-click to edit Pressure P1 (bar)"
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                handleStartEdit('branches', r.nodeNumber, 'p1', r.p1);
                              }}
                            >
                              {r.p1} bar
                            </span>
                          )}
                          {' / '}
                          {isT1Editing ? (
                            <input
                              type="number"
                              autoFocus
                              data-testid={`branch-edit-t1-${r.nodeNumber}`}
                              value={editingCell.value}
                              onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                              onBlur={handleCommitEdit}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleCommitEdit();
                                if (e.key === 'Escape') setEditingCell(null);
                              }}
                              className="w-12 px-1 py-0.5 text-xs border rounded bg-white dark:bg-slate-800"
                            />
                          ) : (
                            <span
                              className={isCellDirty('branches', r.nodeNumber, 't1') ? 'text-amber-600 font-bold' : ''}
                              title="Double-click to edit Temperature T1 (°C)"
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                handleStartEdit('branches', r.nodeNumber, 't1', r.t1);
                              }}
                            >
                              {r.t1}°C
                            </span>
                          )}
                        </td>

                        <td className="px-1 py-0.5 text-right">
                          <button
                            type="button"
                            data-testid={`edit-branch-btn-${r.nodeNumber}`}
                            aria-label={`Edit branch ${r.branchName}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedBranchNode((prev) => (prev === r.nodeNumber ? null : r.nodeNumber));
                            }}
                            className="p-0.5 rounded text-slate-400 hover:text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-950/50"
                            title="Edit full branch details (NPS, Bore, Wall, P1, T1-T3, Fluid)"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr
                          data-testid={`branch-detail-editor-${r.nodeNumber}`}
                          className="bg-purple-50/50 dark:bg-purple-950/20"
                        >
                          <td colSpan={6} className="p-2">
                            <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                              <div className="col-span-2">
                                <label className="block text-slate-500 uppercase">Branch Tag</label>
                                <input
                                  type="text"
                                  aria-label="Edit Branch Tag"
                                  value={r.branchName}
                                  onChange={(e) => updateBranchRow(r.nodeNumber, { branchName: e.target.value })}
                                  className="w-full px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                                />
                              </div>
                              <div>
                                <label className="block text-slate-500 uppercase">ASME NPS</label>
                                <select
                                  aria-label="Edit Branch ASME NPS"
                                  value={Object.values(STANDARD_ASME_PIPE_SPECS).find((s) => Math.abs(s.dnMm - r.boreMm) < 0.5)?.nps ?? 'custom'}
                                  onChange={(e) => {
                                    const spec = Object.values(STANDARD_ASME_PIPE_SPECS).find((s) => s.nps === e.target.value);
                                    if (spec) {
                                      updateBranchRow(r.nodeNumber, {
                                        boreMm: spec.dnMm,
                                        outerDiameterMm: spec.outerDiameterMm,
                                        wallThickness: spec.wallThicknessStdMm,
                                      });
                                    }
                                  }}
                                  className="w-full px-1 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                                >
                                  {Object.values(STANDARD_ASME_PIPE_SPECS).map((s) => (
                                    <option key={s.nps} value={s.nps}>{s.nps}</option>
                                  ))}
                                  <option value="custom">Custom</option>
                                </select>
                              </div>
                              <div>
                                <label className="block text-slate-500 uppercase">Bore (mm)</label>
                                <input
                                  type="number"
                                  aria-label="Edit Branch Bore (mm)"
                                  value={r.boreMm}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (!Number.isFinite(v) || v <= 0) return;
                                    const nps = Object.values(STANDARD_ASME_PIPE_SPECS).find(
                                      (s) => Math.abs(s.dnMm - v) < 0.5,
                                    );
                                    updateBranchRow(r.nodeNumber, {
                                      boreMm: v,
                                      outerDiameterMm: nps ? nps.outerDiameterMm : undefined,
                                      ...(nps ? { wallThickness: nps.wallThicknessStdMm } : {}),
                                    });
                                  }}
                                  className="w-full px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                                />
                              </div>
                              <div>
                                <label className="block text-slate-500 uppercase">Wall (mm)</label>
                                <input
                                  type="number"
                                  step="0.01"
                                  aria-label="Edit Branch Wall (mm)"
                                  value={r.wallThickness}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v)) updateBranchRow(r.nodeNumber, { wallThickness: v });
                                  }}
                                  className="w-full px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                                />
                              </div>
                              <div>
                                <label className="block text-slate-500 uppercase">Fluid (kg/m³)</label>
                                <input
                                  type="number"
                                  step="10"
                                  aria-label="Edit Branch Fluid Density"
                                  value={r.fluidDensity ?? 1000}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v)) updateBranchRow(r.nodeNumber, { fluidDensity: v });
                                  }}
                                  className="w-full px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                                />
                              </div>
                              <div>
                                <label className="block text-slate-500 uppercase">P1 (bar)</label>
                                <input
                                  type="number"
                                  step="0.1"
                                  aria-label="Edit Branch P1"
                                  value={r.p1}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v)) updateBranchRow(r.nodeNumber, { p1: v });
                                  }}
                                  className="w-full px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                                />
                              </div>
                              <div>
                                <label className="block text-slate-500 uppercase">T1 (°C)</label>
                                <input
                                  type="number"
                                  aria-label="Edit Branch T1"
                                  value={r.t1}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v)) updateBranchRow(r.nodeNumber, { t1: v });
                                  }}
                                  className="w-full px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                                />
                              </div>
                              <div>
                                <label className="block text-slate-500 uppercase">T2 / T3</label>
                                <div className="flex gap-1">
                                  <input
                                    type="number"
                                    placeholder="T2"
                                    aria-label="Edit Branch T2"
                                    value={r.t2 ?? ''}
                                    onChange={(e) => {
                                      const v = e.target.value.trim();
                                      updateBranchRow(r.nodeNumber, { t2: v ? Number(v) : undefined });
                                    }}
                                    className="w-1/2 px-1 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                                  />
                                  <input
                                    type="number"
                                    placeholder="T3"
                                    aria-label="Edit Branch T3"
                                    value={r.t3 ?? ''}
                                    onChange={(e) => {
                                      const v = e.target.value.trim();
                                      updateBranchRow(r.nodeNumber, { t3: v ? Number(v) : undefined });
                                    }}
                                    className="w-1/2 px-1 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                                  />
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {activeTableTab === 'restraints' && (
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 sticky top-0 z-10">
              <tr>
                <th className="px-2 py-1">Node</th>
                <th className="px-2 py-1">Support Tag</th>
                <th className="px-2 py-1">Type</th>
                <th className="px-2 py-1">Friction</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
              {restraintRows.length === 0 ? (
                <tr>
                  <td colSpan={4} className="p-3 text-center text-slate-400 italic">No supports tagged</td>
                </tr>
              ) : (
                restraintRows.map((r, i) => {
                  const isSelected = selectedNode === r.nodeNumber;
                  const isTagEditing = editingCell?.nodeNumber === r.nodeNumber && editingCell?.field === 'nodeName';
                  return (
                    <tr
                      key={`${r.nodeNumber}-${i}`}
                      ref={(el) => {
                        if (isSelected && el) el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
                      }}
                      onClick={() => onSelectNode(r.nodeNumber)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-cyan-100 dark:bg-cyan-950/70 border-l-4 border-cyan-500 font-semibold text-cyan-900 dark:text-cyan-200'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-900'
                      }`}
                    >
                      <td className="px-2 py-0.5 font-bold text-blue-600">{r.nodeNumber}</td>
                      <td
                        className={`px-2 py-0.5 ${isCellDirty('restraints', r.nodeNumber, 'nodeName') ? 'text-amber-600 font-bold' : ''}`}
                        onDoubleClick={() => handleStartEdit('restraints', r.nodeNumber, 'nodeName', r.nodeName)}
                      >
                        {isTagEditing ? (
                          <input
                            type="text"
                            autoFocus
                            value={editingCell.value}
                            onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                            onBlur={handleCommitEdit}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleCommitEdit();
                              if (e.key === 'Escape') setEditingCell(null);
                            }}
                            className="w-20 px-1 py-0.2 text-xs border rounded bg-white dark:bg-slate-800"
                          />
                        ) : (
                          <span>{r.nodeName}</span>
                        )}
                      </td>
                      <td className="px-2 py-0.5 font-semibold text-purple-600">{r.restraintType}</td>
                      <td className="px-2 py-0.5 text-slate-400">{r.friction ?? 0.3}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {activeTableTab === 'weights' && (
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 sticky top-0 z-10">
              <tr>
                <th className="px-2 py-1">Node</th>
                <th className="px-2 py-1">Component</th>
                <th className="px-2 py-1">Weight</th>
                <th className="px-2 py-1">Ref No</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
              {weightRows.length === 0 ? (
                <tr>
                  <td colSpan={4} className="p-3 text-center text-slate-400 italic">No valves or components tagged</td>
                </tr>
              ) : (
                weightRows.map((r, i) => {
                  const isSelected = selectedNode === r.nodeNumber;
                  return (
                    <tr
                      key={`${r.nodeNumber}-${i}`}
                      ref={(el) => {
                        if (isSelected && el) el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
                      }}
                      onClick={() => onSelectNode(r.nodeNumber)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-cyan-100 dark:bg-cyan-950/70 border-l-4 border-cyan-500 font-semibold text-cyan-900 dark:text-cyan-200'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-900'
                      }`}
                    >
                      <td className="px-2 py-0.5 font-bold text-blue-600">{r.nodeNumber}</td>
                      <td className="px-2 py-0.5 font-semibold text-emerald-600">{r.componentType}</td>
                      <td className="px-2 py-0.5">{r.weight} kg</td>
                      <td className="px-2 py-0.5 text-slate-500">{r.componentRefNo}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {activeTableTab === 'dtxr' && (
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 sticky top-0 z-10">
              <tr>
                <th className="px-2 py-1">Node</th>
                <th className="px-2 py-1">Branch</th>
                <th className="px-2 py-1">Displacement / Vector</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
              {dtxrRows.length === 0 ? (
                <tr>
                  <td colSpan={3} className="p-3 text-center text-slate-400 italic">No nozzles or displacements</td>
                </tr>
              ) : (
                dtxrRows.map((r, i) => {
                  const isSelected = selectedNode === r.nodeNumber;
                  return (
                    <tr
                      key={`${r.nodeNumber}-${i}`}
                      ref={(el) => {
                        if (isSelected && el) el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
                      }}
                      onClick={() => onSelectNode(r.nodeNumber)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-cyan-100 dark:bg-cyan-950/70 border-l-4 border-cyan-500 font-semibold text-cyan-900 dark:text-cyan-200'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-900'
                      }`}
                    >
                      <td className="px-2 py-0.5 font-bold text-blue-600">{r.nodeNumber}</td>
                      <td className="px-2 py-0.5">{r.branchName}</td>
                      <td className="px-2 py-0.5 text-slate-500 font-mono">{r.dtxr}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
