import {
  Loader2,
  RotateCcw,
  Search,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import type { OcrProfileId } from '@/core/ocr/ocrProfiles';

export interface OcrEngineOption {
  id: string;
  label: string;
}

export interface OcrProfileOption {
  id: OcrProfileId;
  label: string;
}

export interface OcrEngineControlsProps {
  engines: OcrEngineOption[];
  engineId: string;
  forceOcr: boolean;
  onEngineChange: (engineId: string) => void;
  onForceOcrChange: (forceOcr: boolean) => void;
}

export function OcrEngineControls({
  engines,
  engineId,
  forceOcr,
  onEngineChange,
  onForceOcrChange,
}: OcrEngineControlsProps) {
  return (
    <div className="grid grid-cols-1 gap-2" data-testid="ocr-engine-controls-workflow">
      <label className="text-xs text-slate-600 dark:text-slate-300">
        Engine
        <select
          className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
          value={engineId}
          data-testid="ocr-engine-select"
          onChange={(event) => onEngineChange(event.currentTarget.value || 'tesseract-js')}
        >
          {engines.map((engine) => (
            <option key={engine.id} value={engine.id}>
              {engine.label}
            </option>
          ))}
        </select>
      </label>

      <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
        <input
          type="checkbox"
          checked={forceOcr}
          onChange={(event) => onForceOcrChange(event.currentTarget.checked)}
        />
        Re-read selectable PDF text with OCR
      </label>
    </div>
  );
}

export function OcrPageProfileControl({
  profiles,
  profileId,
  disabled,
  onProfileChange,
}: OcrPageProfileControlProps) {
  return (
    <div className="text-xs">
      <label className="block font-semibold text-slate-800 dark:text-slate-100">
        Recognition profile
        <select
          className="mt-1 block w-full min-w-0 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs font-normal dark:border-slate-700 dark:bg-slate-900"
          value={profileId}
          disabled={disabled}
          onChange={(event) => onProfileChange(event.currentTarget.value as OcrProfileId)}
        >
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>{pageProfileLabel[profile.id] ?? profile.label}</option>
          ))}
        </select>
      </label>
      <p className="mt-1 text-slate-600 dark:text-slate-400">{pageProfileHelp[profileId]} Use separate runs for pages that need different treatment.</p>
    </div>
  );
}

interface OcrPageProfileControlProps {
  profiles: OcrProfileOption[];
  profileId: OcrProfileId;
  disabled: boolean;
  onProfileChange: (profileId: OcrProfileId) => void;
}

const pageProfileLabel: Partial<Record<OcrProfileId, string>> = {
  'clean-scan': 'General / mixed content',
  'low-quality-scan': 'Faint or noisy scan',
  'region-only': 'Minimal layout analysis',
};

const pageProfileHelp: Record<OcrProfileId, string> = {
  'clean-scan': 'Start here for readable pages with mixed content.',
  'low-quality-scan': 'Use for faint, blurry, or noisy scans.',
  'table-heavy': 'Use when the selected pages are mostly tables.',
  'engineering-drawing': 'Use for drawing labels, notes, and title blocks.',
  'region-only': 'Keeps basic text grouping and skips table detection.',
  'force-ocr': 'Run recognition even when the PDF already has selectable text.',
};

export interface OcrRunActionsProps {
  running: boolean;
  onRun: () => void;
  onClear: () => void;
  onCancel?: () => void;
  runDisabled?: boolean;
  runLabel?: string;
  clearDisabled?: boolean;
  showClear?: boolean;
}

export function OcrRunActions({
  running,
  onRun,
  onClear,
  onCancel,
  runDisabled = false,
  runLabel = 'Recognize text',
  clearDisabled = false,
  showClear = true,
}: OcrRunActionsProps) {
  return (
    <div className="flex flex-wrap gap-2" data-testid="ocr-run-actions-workflow">
      <Button
        type="button"
        size="sm"
        onClick={onRun}
        disabled={running || runDisabled}
        className="h-auto min-h-11 max-w-full whitespace-normal py-2 text-left md:h-auto md:min-h-8"
        data-testid="run-ocr-button"
      >
        {running ? (
          <>
            <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
            Recognizing
          </>
        ) : (
          <>
            <Search className="mr-1 h-3.5 w-3.5" />
            {runLabel}
          </>
        )}
      </Button>

      {running && onCancel ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={onCancel}
          data-testid="cancel-ocr-button"
        >
          Cancel
        </Button>
      ) : null}

      {showClear ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={onClear}
          disabled={running || clearDisabled}
          data-testid="clear-ocr-button"
        >
          <RotateCcw className="mr-1 h-3.5 w-3.5" />
          Reset OCR
        </Button>
      ) : null}
    </div>
  );
}
