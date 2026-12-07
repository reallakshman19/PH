import type { MacroMutableState, SideEffect } from './registry';
import type { MacroPageLineageEntry } from './pageLineage';

export interface MacroTransactionSnapshot {
  workingBytes: Uint8Array;
  /** Progressive execution uses immutable accepted byte arrays. */
  immutableBytes?: boolean;
  pageCount: number;
  selectedPages: number[];
  currentPage?: number;
  pageLineage?: MacroPageLineageEntry[];
  lineageOrdinal?: number;
  pageTargetsUncertain?: boolean;
  selectionUncertain?: boolean;
  outputFiles: { name: string; bytes: Uint8Array }[];
  templateVars: Record<string, string>;
  namedOutputs?: Record<string,Uint8Array|null>;
  writerState?:MacroMutableState['writerState'];
}

export function beginMacroTransaction(
  state: MacroMutableState,
  immutableBytes=false,
): MacroTransactionSnapshot {
  return {
    workingBytes: immutableBytes?state.workingBytes:new Uint8Array(state.workingBytes),
    immutableBytes,
    pageCount: state.pageCount,
    selectedPages: [...state.selectedPages],
    currentPage: state.currentPage,
    pageLineage: state.pageLineage?.map((entry) => ({ ...entry })),
    lineageOrdinal: state.lineageOrdinal,
    pageTargetsUncertain: state.pageTargetsUncertain,
    selectionUncertain: state.selectionUncertain,
    outputFiles: state.outputFiles.map((file) => ({
      name: file.name,
      bytes: immutableBytes?file.bytes:new Uint8Array(file.bytes),
    })),
    templateVars: { ...state.templateVars },
    namedOutputs: {...state.namedOutputs},
    writerState:state.writerState,
  };
}

export function rollbackMacroTransaction(
  state: MacroMutableState,
  snapshot: MacroTransactionSnapshot,
): void {
  state.workingBytes = snapshot.immutableBytes?snapshot.workingBytes:new Uint8Array(snapshot.workingBytes);
  state.pageCount = snapshot.pageCount;
  state.selectedPages = [...snapshot.selectedPages];
  state.currentPage = snapshot.currentPage;
  state.pageLineage = snapshot.pageLineage?.map((entry) => ({ ...entry }));
  state.lineageOrdinal = snapshot.lineageOrdinal;
  state.pageTargetsUncertain = snapshot.pageTargetsUncertain;
  state.selectionUncertain = snapshot.selectionUncertain;
  state.outputFiles = snapshot.outputFiles.map((file) => ({
    name: file.name,
    bytes: snapshot.immutableBytes?file.bytes:new Uint8Array(file.bytes),
  }));

  state.templateVars = { ...snapshot.templateVars };
  state.namedOutputs = {...snapshot.namedOutputs};
  state.writerState=snapshot.writerState;
}

export function applyMacroSideEffects(
  sideEffects: SideEffect[],
  state: MacroMutableState,
): void {
  for (const effect of sideEffects) {
    if (effect.type === 'bytes_updated') {
      state.workingBytes = effect.bytes;
      continue;
    }

    if (effect.type === 'page_count_changed') {
      state.pageCount = effect.newCount;
      state.selectedPages = state.selectedPages.filter(
        (page) => page >= 1 && page <= effect.newCount,
      );
      continue;
    }

    if (effect.type === 'output_file') {
      state.outputFiles.push({
        name: effect.name,
        bytes: effect.bytes,
      });
      continue;
    }

    if (effect.type === 'selection_changed') {
      state.selectedPages = effect.selectedPages;
      continue;
    }

    if (effect.type === 'current_page_changed') {
      state.currentPage = effect.currentPage;
      continue;
    }

    if (effect.type === 'log') {
      state.logs.push(effect.message);
    }
  }
}

export function buildMacroRollbackMessage(
  ctx: { fileName: string },
  stepIndex: number,
  op: string,
  message?: string,
): string {
  return [
    `Macro rolled back for ${ctx.fileName}`,
    `at step ${stepIndex + 1}`,
    `(${op})`,
    message ? `: ${message}` : '',
  ].join(' ');
}