import React from 'react';
import { AlertTriangle, CheckCircle2, FlaskConical, Play, Square } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@/components/ui/Button';
import { useSessionStore } from '@/core/session/store';
import type { MacroRecipe } from '@/core/macro/types';
import {
  validateRecipeBeforeRun,
  type PreflightReport,
} from '@/core/macro/validation/validator';
import { runMacroRecipeAgainstSession } from '@/core/macro/sessionRunner';
import { tryVerifiedSessionSplit } from '@/core/macro/verifiedSessionSplit';
import { analyzeMacroWorkflowRisk } from '@/core/macro/risk';
import { sameMacroPreview, snapshotMacroPreview, type MacroPreviewIdentity } from '@/core/macro/previewIdentity';

export interface MacroBuilderExecutionPanelProps {
  recipe: MacroRecipe;
  validationValid: boolean;
  donorFiles?: Record<string, Uint8Array>;
}

export function MacroBuilderExecutionPanel({
  recipe,
  validationValid,
  donorFiles = {},
}: MacroBuilderExecutionPanelProps): React.ReactElement {
  // Observe the full session so every revision, PageId or selection change
  // invalidates previews created for a different editing context.
  const session = useSessionStore(useShallow((state) => state));
  const workingBytes = session.workingBytes;
  const fileName = session.fileName;
  const recipeSignature = React.useMemo(() => JSON.stringify(recipe), [recipe]);
  const riskAnalysis = React.useMemo(() => analyzeMacroWorkflowRisk(recipe), [recipe]);
  const currentIdentity = snapshotMacroPreview(recipeSignature, session);

  const [preflight, setPreflight] = React.useState<PreflightReport | null>(null);
  const [preflightIdentity, setPreflightIdentity] = React.useState<MacroPreviewIdentity | null>(null);
  const [completedRunIdentity, setCompletedRunIdentity] = React.useState<MacroPreviewIdentity | null>(null);
  const [status, setStatus] = React.useState<'idle' | 'testing' | 'running' | 'success' | 'error'>('idle');
  const [message, setMessage] = React.useState<string | null>(null);
  const [logs, setLogs] = React.useState<string[]>([]);
  const controllerRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => {
    controllerRef.current?.abort('Workflow builder closed');
  }, []);

  const hasDocument = Boolean(workingBytes && fileName);
  const busy = status === 'testing' || status === 'running';
  const canTest = validationValid && hasDocument && !busy;
  const canRun = recipe.steps.length > 0 && hasDocument && !busy;
  const assessmentCurrent = sameMacroPreview(preflightIdentity, currentIdentity);
  // A successful Run changes the revision and invalidates its preceding
  // preflight; do not suppress the actual completion outcome.
  const completionCurrent = sameMacroPreview(completedRunIdentity, currentIdentity);

  const buildPreflight = async (): Promise<{
    report: PreflightReport;
    identity: MacroPreviewIdentity;
  } | null> => {
    const before = useSessionStore.getState();
    if (!before.fileName || !before.workingBytes || !validationValid) return null;
    const identity = snapshotMacroPreview(recipeSignature, before);
    const report = await validateRecipeBeforeRun(
      { ...recipe, dryRun: true },
      {
        pageCount: Math.max(1, before.pageCount),
        selectedPages: before.selectedPages,
        currentPage: before.viewState.currentPage,
        fileName: before.fileName,
        donorFiles,
        now: new Date(),
      },
    );
    if (!sameMacroPreview(identity, snapshotMacroPreview(recipeSignature, useSessionStore.getState()))) {
      throw new Error('Document or selection changed during preflight; run Test Run again.');
    }
    setPreflight(report);
    setPreflightIdentity(identity);
    setLogs(report.dryRunLogs);
    return { report, identity };
  };

  const handleTestRun = async () => {
    if (!canTest) return;
    setStatus('testing');
    setMessage(null);
    setPreflight(null);
    setPreflightIdentity(null);
    setCompletedRunIdentity(null);
    setLogs([]);

    try {
      const checked = await buildPreflight();
      if (!checked) {
        setStatus('error');
        setMessage('A valid workflow and an open PDF are required.');
        return;
      }

      if (checked.report.isValid) {
        setStatus('idle');
        setMessage(
          riskAnalysis.risk === 'preview-required'
            ? 'Test Run complete. Review the proposed page changes.'
            : 'Test Run complete. Review the impact summary before running.',
        );
      } else {
          setStatus('error');
        setMessage('Test Run found issues. Review the details; applicable operations may still run.');
      }
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };

  const handleRun = async () => {
    if (!canRun) return;

    setStatus('testing');
    setMessage(null);
    setPreflight(null);
    setPreflightIdentity(null);
    setCompletedRunIdentity(null);
    setLogs([]);

    try {
      if (riskAnalysis.destructiveOps.includes('split_pages')) {
        const controller = new AbortController();
        controllerRef.current?.abort('Superseded by a new workflow run');
        controllerRef.current = controller;
        setStatus('running');
        const split = await tryVerifiedSessionSplit(recipe, () => undefined, {
          signal: controller.signal,
          expectedPreview: snapshotMacroPreview(recipeSignature, useSessionStore.getState()),
        });
        if (split) {
        setStatus(split.status === 'saved' ? 'success' : split.status === 'cancelled' ? 'idle' : 'error');
        setMessage(split.message);
        setCompletedRunIdentity(snapshotMacroPreview(recipeSignature, useSessionStore.getState()));
        return;
        }
      }
      const live = snapshotMacroPreview(recipeSignature, useSessionStore.getState());

      const controller = new AbortController();
      controllerRef.current?.abort('Superseded by a new workflow run');
      controllerRef.current = controller;
      setStatus('running');

      const result = await runMacroRecipeAgainstSession(
        {
          ...recipe,
          dryRun: false,
        },
        {
          saveOutputs: true,
          donorFiles,
          abortSignal: controller.signal,
          expectedPreview: live,
        },
      );

      setLogs(result.logs);

      if (result.status === 'cancelled') {
        setStatus('idle');
        setMessage(result.recoveryOutcome==='recovered'?'Workflow cancelled. Completed PDFs retained in Automate for saving.':'Workflow cancelled before document commit.');
        return;
      }

      if (result.status === 'timed-out') {
        setStatus('error');
        setMessage(result.recoveryOutcome==='recovered'?'Workflow timed out. Completed PDFs retained in Automate for saving.':'Workflow timed out. The document was not committed.');
        return;
      }

      if (result.recoveryOutcome === 'recovered') {
        setCompletedRunIdentity(snapshotMacroPreview(recipeSignature, useSessionStore.getState()));
        setStatus('error');
        setMessage('Original document retained. Recovered workflow PDFs are available in Automate for saving.');
        return;
      }
      if (result.status === 'failed' || result.success === false) {
        setStatus('error');
        setMessage(result.stepResults?.find(step=>step.status==='error'&&step.message)?.message ?? result.logs.at(-1) ?? 'Workflow failed.');
        return;
      }

      setCompletedRunIdentity(snapshotMacroPreview(recipeSignature, useSessionStore.getState()));
      setStatus('success');
      const hasWarnings = result.outcome === 'no_changes_applied' || result.outcome === 'partially_completed' || result.outcome === 'completed_with_warnings' || result.stepResults?.some(step => step.status !== 'success');
      setMessage(
        result.publicationMode==='separate_outputs' ? 'Workflow ran on a separate copy. Original unchanged; save the queued remainder and extracted PDFs in Automate.' : result.outcome==='no_changes_applied' ? 'No document changes applied; original retained. '+(result.stepResults?.find(step=>step.status!=='success')?.message??'') : hasWarnings ? 'Workflow completed with warnings. Review Run details for skipped or partially completed operations.' : result.outputFiles.length > 0
          ? `Workflow complete. ${result.outputFiles.length} output PDF(s) queued in Automate for saving. Save before reloading.`
          : 'Workflow complete. The active document was updated.',
      );
    } catch (error) {
      if (controllerRef.current?.signal.aborted) {
        setStatus('idle');
        setMessage('Workflow cancelled.');
        return;
      }
      setStatus('error');
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      controllerRef.current = null;
    }
  };

  const cancel = () => {
    controllerRef.current?.abort('Cancelled by user');
  };

  return (
    <section
      aria-label="Workflow execution"
      className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900"
      data-testid="macro-builder-execution"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="m-0 text-sm font-semibold text-slate-900 dark:text-slate-100">
            Test and run
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Test Run previews document impact without committing changes.
          </p>
        </div>

        {completionCurrent && status === 'success' ? (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
        ) : assessmentCurrent && status === 'error' ? (
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
        ) : null}
      </div>

      {riskAnalysis.risk === 'preview-required' ? (
        <div
          className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-2 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
          data-testid="macro-builder-preview-required"
        >
          <strong>Document structure changes.</strong>{' '}
          Review the optional Test Run if desired. Existing save and recovery safeguards remain active.
        </div>
      ) : null}

      {!hasDocument ? (
        <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          Open a PDF to test or run this workflow.
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void handleTestRun()}
          disabled={!canTest}
          data-testid="macro-builder-test-run"
        >
          <FlaskConical className="mr-1 h-3.5 w-3.5" />
          {status === 'testing' ? 'Testing…' : 'Test Run'}
        </Button>

        <Button
          type="button"
          size="sm"
          onClick={() => void handleRun()}
          disabled={!canRun}
          data-testid="macro-builder-run"
        >
          <Play className="mr-1 h-3.5 w-3.5" />
          {status === 'running' ? 'Running…' : 'Run'}
        </Button>

        {status === 'running' ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={cancel}
            data-testid="macro-builder-cancel"
          >
            <Square className="mr-1 h-3.5 w-3.5" />
            Cancel
          </Button>
        ) : null}
      </div>

      {message && (assessmentCurrent || completionCurrent || status === 'error') ? (
        <p
          className="mt-3 text-xs text-slate-700 dark:text-slate-300"
          role="status"
        >
          {message}
        </p>
      ) : null}

      {preflight && assessmentCurrent ? (
        <WorkflowPreflight report={preflight} />
      ) : null}

      {logs.length > 0 && (assessmentCurrent || completionCurrent || status === 'error') ? (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-slate-600 dark:text-slate-300">
            Run details
          </summary>
          <div className="mt-2 max-h-36 overflow-auto rounded bg-slate-950 p-2 font-mono text-[10px] text-slate-200">
            {logs.map((line, index) => (
              <div key={`${index}-${line}`}>{line}</div>
            ))}
          </div>
        </details>
      ) : null}
    </section>
  );
}

function WorkflowPreflight({
  report,
}: {
  report: PreflightReport;
}) {
  const diff = report.dryRunDiff;

  return (
    <div
      className="mt-3 rounded-md border border-slate-200 bg-white p-2 text-xs dark:border-slate-700 dark:bg-slate-950"
      data-testid="macro-builder-preflight"
    >
      <div className="font-semibold text-slate-800 dark:text-slate-100">
        Impact summary
      </div>

      {diff ? (
        <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300">
          <span>Pages</span>
          <span>{diff.initialPageCount} → {diff.finalPageCount}</span>
          <span>Document changes</span>
          <span>{diff.modifiedBytes ? 'Yes' : 'No'}</span>
          <span>Output files</span>
          <span>{diff.outputFiles.length}</span>
          <span>Warnings</span>
          <span>{report.warnings.length}</span>
        </div>
      ) : null}

      {report.errors.length > 0 ? (
        <ul className="mt-2 list-disc pl-4 text-red-700 dark:text-red-300">
          {report.errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      ) : null}

      {report.warnings.length > 0 ? (
        <ul className="mt-2 list-disc pl-4 text-amber-700 dark:text-amber-300">
          {report.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
