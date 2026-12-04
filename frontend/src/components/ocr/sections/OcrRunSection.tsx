import React from 'react';
import {
  PlayCircle,
  Settings2,
} from 'lucide-react';
import { OcrSectionShell } from './OcrSectionShell';

export interface OcrRunSectionProps {
  engineControls?: React.ReactNode;
  executionSettings?: React.ReactNode;
  pipelineMode?: React.ReactNode;
  workerMode?: React.ReactNode;
  batchQueue?: React.ReactNode;
  runControls?: React.ReactNode;
  executionDiagnostics?: React.ReactNode;
  pageScopeControls?: React.ReactNode;
  progress?: React.ReactNode;
  statusMessage?: React.ReactNode;
  errorMessage?: string | null;
}

export const OcrRunSection: React.FC<OcrRunSectionProps> = ({
  engineControls,
  executionSettings,
  pipelineMode,
  workerMode,
  batchQueue,
  runControls,
  executionDiagnostics,
  pageScopeControls,
  progress,
  statusMessage,
  errorMessage,
}) => {
  const hasAdvancedSettings = Boolean(
    engineControls || pipelineMode || workerMode || executionSettings || executionDiagnostics,
  );
  const [advancedOpen, setAdvancedOpen] = React.useState(false);

  return (
    <OcrSectionShell
      title="Page selection"
      icon={<PlayCircle className="h-4 w-4 text-emerald-600" />}
      testId="ocr-run-section"
    >
      {pageScopeControls ? (
        <div data-testid="ocr-run-page-scope">
          {pageScopeControls}
        </div>
      ) : null}

      {statusMessage ? (
        <div
          className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200"
          role="status"
          data-testid="ocr-run-status"
        >
          {statusMessage}
        </div>
      ) : null}

      {runControls ? (
        <div data-testid="ocr-run-controls">{runControls}</div>
      ) : null}

      {progress ? (
        <div data-testid="ocr-run-progress">
          {progress}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
          data-testid="ocr-run-error"
        >
          <span className="font-semibold">OCR could not continue. </span>
          {errorMessage}
        </div>
      ) : null}

      {batchQueue ? <div data-testid="ocr-run-batch-queue">{batchQueue}</div> : null}

      {hasAdvancedSettings ? (
        <details
          className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950"
          data-testid="ocr-run-advanced-settings"
          open={advancedOpen}
          onToggle={(event) => {
            setAdvancedOpen(event.currentTarget.open);
          }}
        >
          <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <Settings2 className="h-3.5 w-3.5" />
            Advanced OCR settings
          </summary>
          <div className="space-y-3 border-t border-slate-100 p-3 dark:border-slate-800">
            {engineControls ? (
              <div data-testid="ocr-run-engine-controls">
                {engineControls}
              </div>
            ) : null}

            {pipelineMode ? (
              <div data-testid="ocr-run-pipeline-mode">
                {pipelineMode}
              </div>
            ) : null}

            {workerMode ? (
              <div data-testid="ocr-run-worker-mode">
                {workerMode}
              </div>
            ) : null}

            {executionSettings ? (
              <div data-testid="ocr-run-execution-settings">
                {executionSettings}
              </div>
            ) : null}

            {executionDiagnostics ? (
              <div data-testid="ocr-run-execution-diagnostics">
                <h5 className="mb-1 text-xs font-semibold">Execution notes</h5>
                {executionDiagnostics}
              </div>
            ) : null}

          </div>
        </details>
      ) : null}
    </OcrSectionShell>
  );
};
