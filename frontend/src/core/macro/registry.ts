import type { MacroStep, MacroExecutionContext } from './types';
import type { MacroPageLineageEntry } from './pageLineage';
import { OperationCancelledError } from '@/core/cancellation/operationCancellation';
import { MacroResourceLimitError } from './resourceBudget';

export type SideEffect =
  | { type: 'bytes_updated'; bytes: Uint8Array }
  /** Audit-only description of an already applied byte mutation. */
  | { type: 'mutation_committed'; byteLength:number }
  | { type: 'output_file'; name: string; bytes: Uint8Array; recoveryCopy?:boolean }
  | { type: 'page_count_changed'; newCount: number }
  | { type: 'selection_changed'; selectedPages: number[] }
  | { type: 'current_page_changed'; currentPage: number }
  | { type: 'log'; message: string }
  | {type:'writer_table_staged';elements:import('@/core/writer-v2/types').WriterElementV2[];assets?:import('@/core/writer-v2/persistence/indexedDbWriterStore').WriterAssetRecordV2[];fallbackBytes?:Uint8Array;project?:import('./workflowProjectDependencies').WorkflowProjectDependencies};

export interface StepResult {
  status: 'success' | 'warning' | 'error';
  message?: string;
  sideEffects: SideEffect[];
  /** Composite operations have already applied child effects in sequence. */
  effectsApplied?: boolean;
  skipped?: boolean;
  /** Structural intent was only partially applied (distinct from ancillary warnings). */
  structuralIncomplete?: boolean;
}

export function compactMacroStepResult(result:StepResult):StepResult{
  return {...result,sideEffects:result.sideEffects.map(effect=>effect.type==='bytes_updated'?{type:'mutation_committed' as const,byteLength:effect.bytes.byteLength}:effect)};
}

export interface MacroMutableState {
  workingBytes: Uint8Array;
  pageCount: number;
  selectedPages: number[];
  /** Current one-based page position at this step of the macro. */
  currentPage?: number;
  pageLineage?: MacroPageLineageEntry[];
  lineageOrdinal?: number;
  pageTargetsUncertain?: boolean;
  selectionUncertain?: boolean;
  templateVars: Record<string, string>;
  logs: string[];
  outputFiles: { name: string; bytes: Uint8Array }[];
  namedOutputs?: Record<string,Uint8Array|null>;
  writerState?:import('./workflowWriterState').WorkflowWriterState;
}

export type StepExecutor<T extends MacroStep = MacroStep> = (
  step: T,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
) => StepResult | Promise<StepResult>;

export class MacroStepRegistry {
  private readonly executors = new Map<string, StepExecutor>();

  register<T extends MacroStep>(
    op: T['op'],
    executor: StepExecutor<T>,
    options?: { override?: boolean },
  ): void {
    if (this.executors.has(op) && !options?.override) {
      throw new Error(
        `[MacroRegistry] Duplicate registration for op "${op}". ` +
        'Pass { override: true } if intentional. ' +
        'Check register-all.ts import order.',
      );
    }

    this.executors.set(op, executor as StepExecutor);
  }

  has(op: string): boolean {
    return this.executors.has(op);
  }

  getRegisteredOps(): string[] {
    return Array.from(this.executors.keys());
  }

  async execute(
    step: MacroStep,
    ctx: MacroExecutionContext,
    state: MacroMutableState,
  ): Promise<StepResult> {
    const executor = this.executors.get(step.op);

    if (!executor) {
      return {
        status: 'error',
        message:
          `[MacroRegistry] No executor registered for op "${step.op}". ` +
          'Did you forget to import the relevant steps file in register-all.ts?',
        sideEffects: [],
      };
    }

    try {
      return await executor(step, ctx, state);
    } catch (err) {
      if (err instanceof OperationCancelledError || err instanceof MacroResourceLimitError) {
        throw err;
      }
      return {
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
        sideEffects: [],
      };
    }
  }
}

export const macroRegistry = new MacroStepRegistry();
