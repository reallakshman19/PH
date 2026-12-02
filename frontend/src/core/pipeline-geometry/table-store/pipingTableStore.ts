/**
 * Piping Table Zustand Store with Dirty Tracking & Bidirectional Round-Trip.
 *
 * Implements the 5 CAESAR II / XML Builder tables:
 * - Coordinates
 * - Branches
 * - Restraints
 * - Weights
 * - DTXR (Valves & Displacements)
 *
 * Invariant INV-4: Pure TypeScript state store without DOM or library dependencies.
 */

import { create } from 'zustand';
import { getDocumentSessionGeneration, useSessionStore } from '../../session/store';
import { extractFullXmlBuilderModel } from '../pipelineModelAggregator';
import type {
  FullXmlBuilderModel,
  PipelineCoordinateExportOptions,
} from '../types';
import {
  computeBranchPatches,
  computeCoordinatePatches,
  computeRestraintPatches,
  parseBranchTsv,
  parseCoordinateTsv,
} from './reverseTransform';
import type { PipingTableActions, PipingTableState, TableKind } from './types';

function recomputeAdjacentSegmentLengths(
  rows: FullXmlBuilderModel['coordinateRows'],
  targetIndex: number,
): FullXmlBuilderModel['coordinateRows'] {
  if (targetIndex < 0 || targetIndex >= rows.length) return rows;
  const next = [...rows];
  const updatePair = (i: number) => {
    if (i < 0 || i >= next.length - 1) return;
    const a = next[i];
    const b = next[i + 1];
    if (a.annotationId === b.annotationId && typeof a.lengthToNextMm === 'number') {
      next[i] = {
        ...a,
        lengthToNextMm: Math.round(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)),
      };
    }
  };
  updatePair(targetIndex - 1);
  updatePair(targetIndex);
  return next;
}

export const usePipingTableStore = create<PipingTableState & PipingTableActions>((set, get) => ({
  // Tab & View Defaults
  activeTableTab: 'coordinates',
  scope: 'page',
  routingMode: 'plan',
  invertYAxis: false,
  branchName: '/CUSTOM-4"-PIPE/B1',
  defaultElevationZ: 100000,
  activeBranchDraft: null,
  lastSyncOptions: {},

  // 5 Data Tables
  coordinateRows: [],
  branchRows: [],
  restraintRows: [],
  weightRows: [],
  dtxrRows: [],

  // Dirty cell tracking
  dirtyCells: {},
  offPageEdits: null,

  // Selection & Telemetry
  selectedNodeNumber: null,
  nodeSelectionRevision: 0,
  selectedRowIndex: null,
  isSyncing: false,
  lastSyncedTimestamp: 0,

  setActiveTableTab: (activeTableTab) => set({ activeTableTab }),
  setScope: (scope) => set({ scope }),
  setRoutingMode: (routingMode) => set({ routingMode }),
  setInvertYAxis: (invertYAxis) => set({ invertYAxis }),
  setBranchName: (branchName) => set({ branchName }),
  setDefaultElevationZ: (defaultElevationZ) => set({ defaultElevationZ }),
  setActiveBranchDraft: (activeBranchDraft) => set({ activeBranchDraft }),

  setSelectedNodeNumber: (selectedNodeNumber) => set((state) => ({
    selectedNodeNumber,
    nodeSelectionRevision: state.nodeSelectionRevision + 1,
  })),
  setSelectedRowIndex: (selectedRowIndex) => set({ selectedRowIndex }),

  // Cell Updates
  updateCoordinateRow: (nodeNumber, patch) => {
    set((state) => {
      const nextDirty = { ...state.dirtyCells };
      Object.keys(patch).forEach((key) => {
        nextDirty[`coordinates:${nodeNumber}:${key}`] = true;
      });

      const targetIdx = state.coordinateRows.findIndex((row) => row.nodeNumber === nodeNumber);
      let nextRows = state.coordinateRows.map((row) =>
        row.nodeNumber === nodeNumber ? { ...row, ...patch } : row,
      );
      if (targetIdx >= 0 && ('x' in patch || 'y' in patch || 'z' in patch)) {
        nextRows = recomputeAdjacentSegmentLengths(nextRows, targetIdx);
      }

      return {
        coordinateRows: nextRows,
        dirtyCells: nextDirty,
      };
    });
  },

  updateBranchRow: (nodeNumber, patch) => {
    set((state) => {
      const nextDirty = { ...state.dirtyCells };
      Object.keys(patch).forEach((key) => {
        nextDirty[`branches:${nodeNumber}:${key}`] = true;
      });

      const nextRows = state.branchRows.map((row) =>
        row.nodeNumber === nodeNumber ? { ...row, ...patch } : row,
      );

      return {
        branchRows: nextRows,
        dirtyCells: nextDirty,
      };
    });
  },

  updateRestraintRow: (nodeNumber, patch) => {
    set((state) => {
      const nextDirty = { ...state.dirtyCells };
      Object.keys(patch).forEach((key) => {
        nextDirty[`restraints:${nodeNumber}:${key}`] = true;
      });

      const nextRows = state.restraintRows.map((row) =>
        row.nodeNumber === nodeNumber ? { ...row, ...patch } : row,
      );

      return {
        restraintRows: nextRows,
        dirtyCells: nextDirty,
      };
    });
  },

  updateWeightRow: (nodeNumber, patch) => {
    set((state) => {
      const nextDirty = { ...state.dirtyCells };
      Object.keys(patch).forEach((key) => {
        nextDirty[`weights:${nodeNumber}:${key}`] = true;
      });

      const nextRows = state.weightRows.map((row) =>
        row.nodeNumber === nodeNumber ? { ...row, ...patch } : row,
      );

      return {
        weightRows: nextRows,
        dirtyCells: nextDirty,
      };
    });
  },

  updateDtxrRow: (nodeNumber, patch) => {
    set((state) => {
      const nextDirty = { ...state.dirtyCells };
      Object.keys(patch).forEach((key) => {
        nextDirty[`dtxr:${nodeNumber}:${key}`] = true;
      });

      const nextRows = state.dtxrRows.map((row) =>
        row.nodeNumber === nodeNumber ? { ...row, ...patch } : row,
      );

      return {
        dtxrRows: nextRows,
        dirtyCells: nextDirty,
      };
    });
  },

  clearDirtyCells: () => set({ dirtyCells: {} }),

  // Forward Sync from Annotations, respecting dirty cells
  syncFromAnnotations: (annotations, getCalibration, options, currentPage = 1) => {
    const {
      scope,
      routingMode,
      invertYAxis,
      branchName,
      defaultElevationZ,
      dirtyCells,
      offPageEdits,
      coordinateRows: prevCoords,
      branchRows: prevBranches,
      restraintRows: prevRestraints,
      weightRows: prevWeights,
      dtxrRows: prevDtxr,
    } = get();

    const opts: PipelineCoordinateExportOptions = {
      branchName,
      routingMode,
      invertYAxis,
      defaultElevationZ,
      ...options,
    };

    // Number the entire document before filtering the view. Drafts follow
    // the source run even when a prior run changes its node numbers.
    const extracted = extractFullXmlBuilderModel(annotations, getCalibration, opts);
    const visibleNodes = scope === 'all'
      ? null
      : new Set(extracted.coordinateRows
        .filter((row) => row.pageNumber === currentPage)
        .map((row) => row.nodeNumber));
    const priorDirty = { ...offPageEdits?.dirtyCells, ...dirtyCells };
    const visibleDirty: Record<string, boolean> = {};
    const offPageDirty: Record<string, boolean> = {};
    const retainEdits = <Row extends { nodeNumber: number }>(
      table: TableKind,
      rows: Row[],
      previous: Row[],
      hidden: Row[] | undefined,
      identify: (row: Row) => string | number,
      fields: (keyof Row & string)[],
    ) => {
      const priorRows = new Map([...(hidden ?? []), ...previous].map((row) => [identify(row), row]));
      const visible: Row[] = [];
      const drafts: Row[] = [];
      for (const row of rows) {
        const isVisible = visibleNodes === null || visibleNodes.has(row.nodeNumber);
        const existing = priorRows.get(identify(row));
        let edited: Row | undefined;
        if (existing) {
          const nextDirty = isVisible ? visibleDirty : offPageDirty;
          for (const field of fields) {
            if (!priorDirty[`${table}:${existing.nodeNumber}:${field}`]) continue;
            edited ??= { ...row };
            edited[field] = existing[field];
            nextDirty[`${table}:${row.nodeNumber}:${field}`] = true;
          }
        }
        if (isVisible) visible.push(edited ?? row);
        else if (edited) drafts.push(edited);
      }
      return { visible, drafts };
    };
    const coordinates = retainEdits(
      'coordinates', extracted.coordinateRows, prevCoords, offPageEdits?.coordinateRows,
      (row) => row.annotationId ? JSON.stringify([row.annotationId, row.segmentIndex ?? 0]) : row.nodeNumber,
      ['x', 'y', 'z', 'branchName'],
    );
    const branches = retainEdits(
      'branches', extracted.branchRows, prevBranches, offPageEdits?.branchRows,
      (row) => row.annotationId ?? row.nodeNumber,
      ['branchName', 'boreMm', 'outerDiameterMm', 'wallThickness', 'p1', 't1', 't2', 't3', 'fluidDensity', 'pipingClass', 'materialName'],
    );
    const restraints = retainEdits(
      'restraints', extracted.restraintRows, prevRestraints, offPageEdits?.restraintRows,
      (row) => row.nodeNumber, ['nodeName', 'restraintType'],
    );
    const weights = retainEdits(
      'weights', extracted.weightRows, prevWeights, offPageEdits?.weightRows,
      (row) => row.nodeNumber, ['componentType', 'rigid', 'endpoint', 'weight', 'componentRefNo'],
    );
    const displacements = retainEdits(
      'dtxr', extracted.dtxrRows, prevDtxr, offPageEdits?.dtxrRows,
      (row) => row.nodeNumber, ['dtxr'],
    );
    const mergedCoordinates = coordinates.visible;

    // Recompute lengthToNextMm if dirty coordinate edits affected a segment
    const finalCoordinates = mergedCoordinates.map((row, idx) => {
      const nextRow = mergedCoordinates[idx + 1];
      if (
        nextRow &&
        row.annotationId === nextRow.annotationId &&
        typeof row.lengthToNextMm === 'number' &&
        (visibleDirty[`coordinates:${row.nodeNumber}:x`] ||
          visibleDirty[`coordinates:${row.nodeNumber}:y`] ||
          visibleDirty[`coordinates:${row.nodeNumber}:z`] ||
          visibleDirty[`coordinates:${nextRow.nodeNumber}:x`] ||
          visibleDirty[`coordinates:${nextRow.nodeNumber}:y`] ||
          visibleDirty[`coordinates:${nextRow.nodeNumber}:z`])
      ) {
        return {
          ...row,
          lengthToNextMm: Math.round(
            Math.hypot(nextRow.x - row.x, nextRow.y - row.y, nextRow.z - row.z),
          ),
        };
      }
      return row;
    });

    set({
      coordinateRows: finalCoordinates,
      branchRows: branches.visible,
      restraintRows: restraints.visible,
      weightRows: weights.visible,
      dtxrRows: displacements.visible,
      dirtyCells: Object.keys(visibleDirty).length === Object.keys(dirtyCells).length
        && Object.keys(visibleDirty).every((key) => dirtyCells[key])
        ? dirtyCells
        : visibleDirty,
      offPageEdits: Object.keys(offPageDirty).length > 0 ? {
        coordinateRows: coordinates.drafts,
        branchRows: branches.drafts,
        restraintRows: restraints.drafts,
        weightRows: weights.drafts,
        dtxrRows: displacements.drafts,
        dirtyCells: offPageDirty,
      } : null,
      lastSyncOptions: opts,
      lastSyncedTimestamp: Date.now(),
    });
  },

  // Reverse Sync: generates patches for annotations from dirty table cells
  computeAnnotationPatches: (annotations, getCalibration) => {
    const { coordinateRows, branchRows, restraintRows, dirtyCells, lastSyncOptions } = get();
    const coordPatches = computeCoordinatePatches(
      annotations,
      coordinateRows,
      dirtyCells,
      getCalibration,
      lastSyncOptions,
    );
    const mergedById = new Map(coordPatches.map(({ id, patch }) => [id, patch]));
    // Each transform returns complete annotation data, so derive later patches
    // from the annotation with its earlier edits already applied.
    const editedAnnotations = () => annotations.map((annotation) => {
      const patch = mergedById.get(annotation.id);
      return patch ? { ...annotation, ...patch } : annotation;
    });
    for (const { id, patch } of computeBranchPatches(editedAnnotations(), branchRows, coordinateRows, dirtyCells)) {
      mergedById.set(id, { ...mergedById.get(id), ...patch });
    }
    for (const { id, patch } of computeRestraintPatches(editedAnnotations(), restraintRows, dirtyCells)) {
      mergedById.set(id, { ...mergedById.get(id), ...patch });
    }

    return Array.from(mergedById.entries()).map(([id, patch]) => ({ id, patch }));
  },

  // TSV Paste handling
  pasteTsvToTable: (tableKind, tsvText) => {
    if (tableKind === 'coordinates') {
      const parsed = parseCoordinateTsv(tsvText);
      if (parsed.length === 0) return false;

      parsed.forEach((item) => {
        if (typeof item.nodeNumber === 'number') {
          get().updateCoordinateRow(item.nodeNumber, item);
        }
      });
      return true;
    }
    if (tableKind === 'branches') {
      const parsed = parseBranchTsv(tsvText);
      if (parsed.length === 0) return false;

      parsed.forEach((item) => {
        if (typeof item.nodeNumber === 'number') {
          get().updateBranchRow(item.nodeNumber, item);
        }
      });
      return true;
    }
    return false;
  },

  getFullModel: (): FullXmlBuilderModel => {
    const { coordinateRows, branchRows, restraintRows, weightRows, dtxrRows } = get();
    return {
      coordinateRows,
      branchRows,
      restraintRows,
      weightRows,
      dtxrRows,
    };
  },
}));

let pipingSession = getDocumentSessionGeneration();
useSessionStore.subscribe(() => {
  const current = getDocumentSessionGeneration();
  if (current === pipingSession) return;
  pipingSession = current;
  usePipingTableStore.setState(usePipingTableStore.getInitialState());
});
