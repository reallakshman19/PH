import { useCallback, useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAnnotationStore } from '../../annotations/store';
import { useCadModelingStore } from '../../cad-modeling/store';
import { useSessionStore } from '../../session/store';
import { getPageViewportHeight } from '../../pages/pageGraph';
import type { PageGraph, PageNode } from '../../pages/types';
import { usePipingTableStore } from './pipingTableStore';
import type { PdfAnnotation, ScaleCalibration } from '../../annotations/types';
import type { PipelineRoutingMode } from '../types';

interface SyncSignature {
  annotations: PdfAnnotation[];
  pageCalibrations: Record<number, ScaleCalibration>;
  branchName: string;
  elevationZ: number;
  routingMode: PipelineRoutingMode;
  invertYAxis: boolean;
  pageGraph: PageGraph<PageNode> | null;
  scope: 'page' | 'all';
  effectivePage: number;
  lastSyncedTimestamp: number;
}

let lastDispatchedSignature: SyncSignature | null = null;

function signaturesEqual(a: SyncSignature | null, b: SyncSignature): boolean {
  if (!a) return false;
  return (
    a.annotations === b.annotations &&
    a.pageCalibrations === b.pageCalibrations &&
    a.branchName === b.branchName &&
    a.elevationZ === b.elevationZ &&
    a.routingMode === b.routingMode &&
    a.invertYAxis === b.invertYAxis &&
    a.pageGraph === b.pageGraph &&
    a.scope === b.scope &&
    a.effectivePage === b.effectivePage &&
    a.lastSyncedTimestamp === b.lastSyncedTimestamp
  );
}

/**
 * Keeps `usePipingTableStore` synchronized with `useAnnotationStore` annotations,
 * `pageCalibrations`, and active piping options regardless of which panel or 3D canvas is open.
 * Deduplicates identical triggers across multiple mounted panels (`DocumentWorkspace`, `TakeoffInspectorTab`, `Cad3DWorkspace`).
 */
export function usePipingModelSync(): void {
  const { annotations, pageCalibrations } = useAnnotationStore(
    useShallow((state) => ({
      annotations: state.annotations,
      pageCalibrations: state.pageCalibrations,
    })),
  );
  const currentPage = useSessionStore((state) => state.viewState.currentPage);
  const pageGraph = useSessionStore((state) => state.pageGraph);

  const { branchName, elevationZ, routingMode } = useCadModelingStore(
    useShallow((state) => ({
      branchName: state.pipingBranchName,
      elevationZ: state.pipingElevationZ,
      routingMode: state.pipingRoutingMode,
    })),
  );

  const { scope, invertYAxis, lastSyncedTimestamp, syncFromAnnotations } = usePipingTableStore(
    useShallow((state) => ({
      scope: state.scope,
      invertYAxis: state.invertYAxis,
      lastSyncedTimestamp: state.lastSyncedTimestamp,
      syncFromAnnotations: state.syncFromAnnotations,
    })),
  );

  const getPageCalibration = useCallback(
    (page: number) => pageCalibrations[page],
    [pageCalibrations],
  );

  const effectivePage = scope === 'page' ? currentPage : 0;
  const prevAnnotationCountRef = useRef(annotations.length);

  useEffect(() => {
    const prevCount = prevAnnotationCountRef.current;
    prevAnnotationCountRef.current = annotations.length;

    // Preserve externally injected / TSV-pasted coordinate rows across page navigation
    // when no source annotations exist, while still clearing if the user deleted the last annotation.
    if (annotations.length === 0 && prevCount === 0) {
      return;
    }

    const nextSig: SyncSignature = {
      annotations,
      pageCalibrations,
      branchName,
      elevationZ,
      routingMode,
      invertYAxis,
      pageGraph,
      scope,
      effectivePage,
      lastSyncedTimestamp,
    };

    if (lastSyncedTimestamp > 0 && signaturesEqual(lastDispatchedSignature, nextSig)) {
      return;
    }

    syncFromAnnotations(
      annotations,
      getPageCalibration,
      {
        branchName,
        startNodeNumber: 100,
        defaultElevationZ: elevationZ,
        routingMode,
        invertYAxis,
        getPageHeightPt: (page) => getPageViewportHeight(pageGraph, page),
      },
      currentPage,
    );

    lastDispatchedSignature = {
      ...nextSig,
      lastSyncedTimestamp: usePipingTableStore.getState().lastSyncedTimestamp,
    };
  }, [
    annotations,
    pageCalibrations,
    getPageCalibration,
    branchName,
    elevationZ,
    routingMode,
    invertYAxis,
    pageGraph,
    scope,
    effectivePage,
    currentPage,
    lastSyncedTimestamp,
    syncFromAnnotations,
  ]);
}
