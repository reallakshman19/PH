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
}

const PRESET_LABELS: Record<OcrExecutionScalePreset, string> = {
  fast: 'Fast Mode (1.5x Scale, Contrast Stretch)',
  balanced: 'Balanced (2.5x Scale, Contrast Stretch)',
  accurate: 'Accurate (300 DPI, Sauvola Adaptive)',
  high: 'Maximum Quality (300 DPI, Sauvola Adaptive)',
  'ten-page-batch': '10-Page Batch Mode (3x, Sauvola Adaptive)',
};

export const OcrExecutionSettingsPanel: React.FC<OcrExecutionSettingsPanelProps> = ({
  policy,
  estimatedMemoryBytes = 0,
  running = false,
  onChange,
  onCancel,
}) => {
  const updatePolicy = (patch: Partial<OcrExecutionPolicy>) => {
    onChange(
      createOcrExecutionPolicy({
        ...policy,
        ...patch,
      }),
    );
  };

  const selectPreset = (preset: OcrExecutionScalePreset) => {
    onChange(createOcrExecutionPolicy({ preset }));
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
            OCR Performance
          </h4>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Choose Fast mode for speed or 10-Page Batch mode for large documents.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2">
        <div className="flex gap-2">
          <button
            type="button"
            className={`flex-1 rounded border px-2 py-1.5 text-xs font-medium transition-colors ${
              policy.preset === 'fast'
                ? 'border-blue-600 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-200'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
            }`}
            onClick={() => selectPreset('fast')}
            disabled={running}
            data-testid="ocr-mode-fast-button"
          >
            (a) Fast Mode
          </button>
          <button
            type="button"
            className={`flex-1 rounded border px-2 py-1.5 text-xs font-medium transition-colors ${
              policy.preset === 'ten-page-batch'
                ? 'border-blue-600 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-200'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
            }`}
            onClick={() => selectPreset('ten-page-batch')}
            disabled={running}
            data-testid="ocr-mode-batch-button"
          >
            (b) 10-Page Batch Mode
          </button>
        </div>

        <label className="text-xs text-slate-600 dark:text-slate-300">
          Preset
          <select
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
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

        <label className="text-xs text-slate-600 dark:text-slate-300">
          Image Preprocessing
          <select
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
            value={policy.preprocessing?.mode ?? 'contrast'}
            data-testid="ocr-execution-preprocessing"
            disabled={running}
            onChange={(event) => {
              const mode = event.currentTarget.value as OcrPreprocessingMode;
              updatePolicy({
                preprocessing: { mode },
              });
            }}
          >
            <option value="unsharp-sauvola">Unsharp + Sauvola (Crisp Book Scans)</option>
            <option value="sauvola">Sauvola Adaptive Binarization (CAD / Blueprints)</option>
            <option value="contrast">Contrast Stretch & Sharpen (Standard Documents)</option>
            <option value="none">None (Raw Raster)</option>
          </select>
        </label>

        <label className="text-xs text-slate-600 dark:text-slate-300">
          Domain Lexicon Tuning
          <select
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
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
            <option value="engineering">Engineering & Industrial (Units, Symbols, CAD)</option>
            <option value="general">General Standard</option>
            <option value="none">None (Raw OCR Tokens)</option>
          </select>
        </label>

        <div className="grid grid-cols-2 gap-2">
          <NumberField
            label="Raster scale"
            value={policy.rasterScale}
            min={0.5}
            max={5}
            step="any"
            disabled={running}
            testId="ocr-execution-scale"
            onChange={(value) => updatePolicy({ rasterScale: value })}
          />

          <NumberField
            label="Max pixels"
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
            label="First page (seconds)"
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
            label="Each additional page (seconds)"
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
            The deadline uses the number of pages in each batch, up to {OCR_MAX_BATCH_TIMEOUT_MS / 1000} seconds.
            Set additional time to zero for a fixed deadline.
          </p>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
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
          Multi-pass fallback (Automatic retry for sparse text / low confidence)
        </label>

        <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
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
          Preserve interword spaces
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
        className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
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
