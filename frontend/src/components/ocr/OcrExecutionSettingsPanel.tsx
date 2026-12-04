import React from 'react';
import {
  Gauge,
  Square,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import {
  createOcrExecutionPolicy,
  formatBytes,
  OCR_EXECUTION_PRESETS,
  OCR_MAX_BATCH_TIMEOUT_MS,
  OCR_MIN_BATCH_TIMEOUT_MS,
  type OcrExecutionPolicy,
  type OcrExecutionScalePreset,
} from '@/core/ocr/ocrExecutionPolicy';
import type { OcrPreprocessingMode } from '@/core/ocr/preprocessing/ocrImagePreprocessor';
import { OcrLanguageSelector } from './languages/OcrLanguageSelector';

export interface OcrExecutionSettingsPanelProps {
  policy: OcrExecutionPolicy;
  estimatedMemoryBytes?: number;
  running?: boolean;
  onChange: (policy: OcrExecutionPolicy) => void;
  onCancel?: () => void;
  showImageCleanup?: boolean;
}

const PRESET_LABELS: Record<OcrExecutionScalePreset, string> = {
  fast: 'Fast',
  balanced: 'Balanced',
  accurate: 'Accurate',
  high: 'Maximum quality',
  'ten-page-batch': '10-page batches',
};

export const OcrExecutionSettingsPanel: React.FC<OcrExecutionSettingsPanelProps> = ({
  policy,
  estimatedMemoryBytes = 0,
  running = false,
  onChange,
  onCancel,
  showImageCleanup = true,
}) => {
  const updatePolicy = (patch: Partial<OcrExecutionPolicy>) => {
    onChange(
      createOcrExecutionPolicy({
        ...policy,
        ...patch,
      }),
    );
  };

  return (
    <div
      className="rounded border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-950"
      data-testid="ocr-execution-settings-panel"
    >
      <div data-testid="ocr-execution-settings" className="sr-only" aria-hidden="true" />
      <div className="mb-2 flex items-center gap-2">
        <Gauge className="h-4 w-4 text-blue-600" />
        <div>
          <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
            Image and text processing
          </h4>
        </div>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-2">
        <label className="text-xs text-slate-600 dark:text-slate-300">
          Processing preset
          <select
            className="mt-1 min-w-0 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
            value={policy.preset}
            data-testid="ocr-execution-preset"
            disabled={running}
            onChange={(event) =>
              onChange(
                createOcrExecutionPolicy({
                  preset: event.currentTarget.value as OcrExecutionScalePreset,
                }),
              )
            }
          >
            {Object.keys(OCR_EXECUTION_PRESETS).map((preset) => (
              <option
                key={preset}
                value={preset}
              >
                {PRESET_LABELS[preset as OcrExecutionScalePreset] ?? preset}
              </option>
            ))}
          </select>
        </label>

        {showImageCleanup && <OcrImageCleanupControl value={policy.preprocessing?.mode ?? 'contrast'} disabled={running}
          onChange={mode => updatePolicy({ preprocessing: { mode } })} />}

        <label className="text-xs text-slate-600 dark:text-slate-300">
          Text corrections
          <select
            className="mt-1 min-w-0 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
            value={policy.domainLexicon ?? 'engineering'}
            data-testid="ocr-execution-domain-lexicon"
            disabled={running}
            onChange={(event) => {
              const domainLexicon = event.currentTarget.value as 'none' | 'general' | 'engineering';
              updatePolicy({
                domainLexicon,
              });
            }}
          >
            <option value="engineering">Engineering and units</option>
            <option value="general">General text</option>
            <option value="none">None (raw text)</option>
          </select>
        </label>

        <details className="rounded border border-slate-200 px-2 py-1.5 dark:border-slate-800">
          <summary className="cursor-pointer text-xs font-medium text-slate-700 dark:text-slate-200">
            Render limits and timeouts
          </summary>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <NumberField
              label="Render scale"
              value={policy.rasterScale}
              min={0.5}
              max={5}
              step="any"
              disabled={running}
              testId="ocr-execution-scale"
              onChange={(value) => updatePolicy({ rasterScale: value })}
            />

            <NumberField
              label="Pixel limit"
              value={policy.maxCanvasPixels}
              min={1_000_000}
              max={64_000_000}
              step={1_000_000}
              disabled={running}
              testId="ocr-execution-max-pixels"
              onChange={(value) => updatePolicy({ maxCanvasPixels: value })}
            />

            <NumberField
              key={`first-page-${policy.preset}`}
              label="First page (s)"
              value={policy.timeoutMs / 1000}
              min={OCR_MIN_BATCH_TIMEOUT_MS / 1000}
              max={OCR_MAX_BATCH_TIMEOUT_MS / 1000}
              step={1}
              validateWholeNumber
              disabled={running}
              testId="ocr-execution-timeout"
              onChange={(value) => updatePolicy({ timeoutMs: value * 1000 })}
            />
            <NumberField
              key={`additional-page-${policy.preset}`}
              label="Extra page (s)"
              value={(policy.timeoutPerAdditionalPageMs ?? 0) / 1000}
              min={0}
              max={OCR_MAX_BATCH_TIMEOUT_MS / 1000}
              step={1}
              validateWholeNumber
              disabled={running}
              testId="ocr-execution-timeout-per-page"
              onChange={(value) => updatePolicy({ timeoutPerAdditionalPageMs: value * 1000 })}
            />
            <p className="col-span-full text-[11px] text-slate-500 dark:text-slate-400">
              Each batch gets the first-page time plus time for each extra page, up to {OCR_MAX_BATCH_TIMEOUT_MS / 1000} seconds.
            </p>
          </div>
        </details>

        <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300">
          <input
            type="checkbox"
            checked={policy.multiPass ?? true}
            disabled={running}
            data-testid="ocr-execution-multi-pass"
            onChange={(event) =>
              updatePolicy({
                multiPass: event.currentTarget.checked,
              })
            }
          />
          Retry sparse or low-confidence text
        </label>

        <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300">
          <input
            type="checkbox"
            checked={policy.preserveInterwordSpaces ?? true}
            disabled={running}
            data-testid="ocr-execution-preserve-spaces"
            onChange={(event) =>
              updatePolicy({
                preserveInterwordSpaces: event.currentTarget.checked,
              })
            }
          />
          Keep spaces between words
        </label>

        <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
          <OcrLanguageSelector
            languageHints={policy.languageHints ?? ['eng']}
            disabled={running}
            onChange={(languageHints) => updatePolicy({ languageHints })}
          />
        </div>

        <div
          className="rounded bg-slate-50 px-2 py-1 text-[11px] text-slate-600 dark:bg-slate-900 dark:text-slate-300"
          data-testid="ocr-execution-memory"
        >
          Estimated raster memory: {formatBytes(estimatedMemoryBytes)}
        </div>
      </div>

      {running ? (
        <div className="mt-3">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onCancel}
            data-testid="ocr-execution-cancel"
          >
            <Square className="mr-1 h-3.5 w-3.5" />
            Cancel OCR
          </Button>
        </div>
      ) : null}
    </div>
  );
};

export function OcrImageCleanupControl({ value, disabled, onChange }: {
  value: OcrPreprocessingMode;
  disabled?: boolean;
  onChange: (mode: OcrPreprocessingMode) => void;
}) {
  return (
    <label className="text-xs text-slate-600 dark:text-slate-300">
      Image cleanup
      <select
        className="mt-1 min-w-0 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
        value={value}
        data-testid="ocr-execution-preprocessing"
        disabled={disabled}
        onChange={event => onChange(event.currentTarget.value as OcrPreprocessingMode)}
      >
        <option value="unsharp-sauvola">Adaptive threshold + sharpness</option>
        <option value="sauvola">Adaptive threshold</option>
        <option value="contrast">Contrast stretch</option>
        <option value="none">None</option>
      </select>
    </label>
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  step,
  validateWholeNumber = false,
  disabled,
  testId,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number | 'any';
  validateWholeNumber?: boolean;
  disabled?: boolean;
  testId: string;
  onChange: (value: number) => void;
}) {
  const [invalidDraft, setInvalidDraft] = React.useState<string | null>(null);
  const errorId = `${testId}-error`;
  return (
    <label className="text-xs text-slate-600 dark:text-slate-300">
      {label}
      <input
        className="mt-1 min-w-0 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
        type="number"
        min={min}
        max={max}
        step={step}
        value={invalidDraft ?? value}
        disabled={disabled}
        aria-invalid={invalidDraft !== null || undefined}
        aria-describedby={invalidDraft !== null ? errorId : undefined}
        data-testid={testId}
        onChange={(event) => {
          const draft = event.currentTarget.value;
          const next = Number(draft);
          if (validateWholeNumber && (!draft || !Number.isInteger(next) || next < min || next > max)) {
            setInvalidDraft(draft);
            return;
          }
          setInvalidDraft(null);
          onChange(next);
        }}
      />
      {invalidDraft !== null && <span id={errorId} role="alert">Enter a whole number from {min} to {max}.</span>}
    </label>
  );
}
