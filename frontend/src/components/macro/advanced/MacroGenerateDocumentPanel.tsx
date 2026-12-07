import { WorkflowRuntimeVariables } from '@/components/macro/builder/WorkflowRuntimeVariables';
import { withRuntimeVariables } from '@/core/macro/runtimeVariables';
import { loadCustomMacroRecipes } from '@/core/macro/recipes/recipeStorage';
import { WorkflowRuntimeInputs } from '@/components/macro/builder/WorkflowRuntimeInputs';
import type { GenerationTemplate } from '@/core/macro/generateDocument/generationTypes';
import React from 'react';
import { ImageIcon, Sparkles } from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { error as logError } from '@/core/logger/service';
import { buildGenerationRecipe } from '@/core/macro/generateDocument/buildGenerationRecipe';
import {interruptedWorkflowOutputs,publishWorkflowOutputs} from '@/core/macro/workflowRecovery';
import { missingRequiredGenerationFields } from '@/core/macro/generateDocument/generationFieldValidation';
import { buildGeneratedDocumentOutputName } from '@/core/macro/generateDocument/generateDocumentOutputName';
import {
  GENERATION_TEMPLATES,
  getGenerationTemplateById,
} from '@/core/macro/generateDocument/generationRecipes';
import type { GenerationField } from '@/core/macro/generateDocument/generationTypes';
import { runGenerationRecipeOnSnapshot } from '@/core/macro/generateDocument/runIsolatedGeneration';
import type { MacroOutputFile } from '@/core/macro/types';
import { useSessionStore } from '@/core/session/store';

export interface MacroGenerateDocumentPanelProps {
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onOutputsProduced?: (outputs: MacroOutputFile[]) => void|Promise<void>;
}

export const MacroGenerateDocumentPanel: React.FC<MacroGenerateDocumentPanelProps> = ({
  disabled = false,
  onBusyChange,
  onOutputsProduced,
}) => {
  const workingBytes = useSessionStore((state) => state.workingBytes);

  const [runtimeValues,setRuntimeValues]=React.useState<Record<string,string>>({});
  const [bindings,setBindings]=React.useState<Record<string,Uint8Array>>({});
  const [savedTemplates,setSavedTemplates]=React.useState<GenerationTemplate[]>(()=>loadCustomMacroRecipes().map(recipe=>({id:'saved:'+recipe.id,name:recipe.name+' (saved workflow)',description:'Generate a separate PDF using your saved workflow.',fields:[],recipe})));
  React.useEffect(()=>{const refresh=()=>setSavedTemplates(loadCustomMacroRecipes().map(recipe=>({id:'saved:'+recipe.id,name:recipe.name+' (saved workflow)',description:'Generate a separate PDF using your saved workflow.',fields:[],recipe})));window.addEventListener('pdfhub:macro-custom-recipes-changed',refresh);window.addEventListener('storage',refresh);return()=>{window.removeEventListener('pdfhub:macro-custom-recipes-changed',refresh);window.removeEventListener('storage',refresh);};},[]);
  const [brandImageDataUrl, setBrandImageDataUrl] = React.useState('');
  const [selectedGenerationId, setSelectedGenerationId] = React.useState(
    GENERATION_TEMPLATES[0]?.id ?? '',
  );
  const [generationValues, setGenerationValues] = React.useState<Record<string, string>>(() => {
    const template = getGenerationTemplateById(GENERATION_TEMPLATES[0]?.id ?? '');
    if (!template) return {};
    return Object.fromEntries(
      template.fields.map((field) => [field.key, resolveFieldDefault(field)]),
    );
  });
  const [isRunning, setIsRunning] = React.useState(false);
  const [logs, setLogs] = React.useState<string[]>([]);
  const [runError, setRunError] = React.useState<string | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const generationAbortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => {
    generationAbortRef.current?.abort('Generate Document panel closed');
  }, []);

  const selectedTemplate = React.useMemo(
    () => getGenerationTemplateById(selectedGenerationId)??savedTemplates.find(template=>template.id===selectedGenerationId),
    [selectedGenerationId,savedTemplates],
  );
  const busy = disabled || isRunning;
  const canGenerate = Boolean(workingBytes && selectedTemplate) && !busy;

  React.useEffect(() => {
    onBusyChange?.(isRunning);
    return () => {
      if (isRunning) onBusyChange?.(false);
    };
  }, [isRunning, onBusyChange]);

  const handleTemplateChange = (newId: string) => {
    setSelectedGenerationId(newId);
    setBindings({});setRuntimeValues({});
    const template = getGenerationTemplateById(newId)??savedTemplates.find(item=>item.id===newId);
    if (!template) {
      setGenerationValues({});
      return;
    }
    setGenerationValues(
      Object.fromEntries(
        template.fields.map((field) => [field.key, resolveFieldDefault(field)]),
      ),
    );
    setLogs([]);
    setRunError(null);
  };

  const updateGenerationValue = (key: string, value: string) => {
    setGenerationValues((current) => ({
      ...current,
      [key]: value,
    }));
  };

  const resetGenerationValues = () => {
    if (!selectedTemplate) {
      setGenerationValues({});
      return;
    }

    setGenerationValues(
      Object.fromEntries(
        selectedTemplate.fields.map((field) => [field.key, resolveFieldDefault(field)]),
      ),
    );
    setLogs([]);
    setRunError(null);
  };

  const generate = async () => {
    if (!workingBytes || !selectedTemplate || disabled || isRunning) return;

    const missing = missingRequiredGenerationFields(
      selectedTemplate,
      generationValues,
    );
    const fieldWarnings=missing.length ? [`[configuration warning] Missing template field${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}. Proceeding with supplied values.`] : [];

    const source = useSessionStore.getState();
    if (!source.documentKey || !source.workingBytes || !source.fileName) {
      setRunError('No active source PDF is available.');
      return;
    }
    const sourceIdentity = {
      documentKey: source.documentKey,
      workingBytes: source.workingBytes,
      fileName: source.fileName,
      pageCount: source.pageCount,
    };
    const controller = new AbortController();
    let sourceChanged = false;
    const stopWatchingSource = useSessionStore.subscribe((live) => {
      if (
        live.documentKey !== sourceIdentity.documentKey
        || live.workingBytes !== sourceIdentity.workingBytes
        || live.fileName !== sourceIdentity.fileName
        || live.pageCount !== sourceIdentity.pageCount
        || live.revisionStoreId !== source.revisionStoreId
        || live.activeRevisionId !== source.activeRevisionId
      ) {
        sourceChanged = true;
      }
    });
    generationAbortRef.current = controller;
    onBusyChange?.(true);
    setIsRunning(true);
    setRunError(null);
    setLogs([]);

    try {
      const now = new Date();
      const finalRecipe = buildGenerationRecipe({
        template: {...selectedTemplate,recipe:withRuntimeVariables(selectedTemplate.recipe,runtimeValues)},
        values: generationValues,
        fileName: sourceIdentity.fileName,
        pageCount: Math.max(1, sourceIdentity.pageCount),
        now,
        brandImageDataUrl: brandImageDataUrl || null,
      });

      // Do not commit generated pages to the live PDF. Each record receives
      // an isolated input snapshot and an independent queued output.
      const result = await runGenerationRecipeOnSnapshot(
        { ...finalRecipe, dryRun: false },
        {
          workingBytes: sourceIdentity.workingBytes,
          pageCount: sourceIdentity.pageCount,
          selectedPages: [...source.selectedPages],
          currentPage: source.viewState.currentPage ?? undefined,
          fileName: sourceIdentity.fileName,
          now,
        },
        controller.signal,
        bindings,
      );

      const provenance={sourceKind:'generated' as const,sourceDocumentKey:sourceIdentity.documentKey,sourceRecipeId:finalRecipe.id};
      if(result.recoveryOutcome==='recovered'||(controller.signal.aborted&&result.success)){
        const files=interruptedWorkflowOutputs(result,buildGeneratedDocumentOutputName(selectedTemplate,generationValues));
        const custody=await publishWorkflowOutputs(files,provenance,onOutputsProduced);
        setLogs([...fieldWarnings,...result.logs,...custody.warnings]);setRunError(custody.retained?'Generation interrupted; completed PDFs retained in the output queue.':'Generation interrupted before any PDF was produced.');return;
      }
      if (result.status === 'cancelled' || controller.signal.aborted) {
        setRunError('Generate Document was cancelled.');
        return;
      }

      if (result.status === 'timed-out') {
        setRunError('Generate Document timed out.');
        return;
      }

      if (result.status === 'failed' || result.success === false) {
        setRunError(result.logs.at(-1) ?? 'Generate Document failed.');
        return;
      }

      setLogs([...fieldWarnings,...(result.logs??[]),...(sourceChanged?['Source changed during generation; separate output retains the captured source snapshot.']:[])]);

      const generatedName = buildGeneratedDocumentOutputName(selectedTemplate, generationValues);
      const prefix = result.outcome === 'no_changes_applied' ? 'Unchanged-' : result.outcome === 'partially_completed' ? 'Partial-' : '';
      const outputs: MacroOutputFile[] = [
        {name: prefix + generatedName, bytes: result.finalBytes},
        ...result.outputFiles,
      ];

      const custody=await publishWorkflowOutputs(outputs,provenance,onOutputsProduced);
      if(custody.warnings.length)setLogs(current=>[...current,...custody.warnings]);
    } catch (error) {
      if (controller.signal.aborted) {
        setRunError('Generate Document was cancelled.');
      } else {
        const message = error instanceof Error ? error.message : String(error);
        setRunError(message);
        logError('macro', 'Failed to generate document', {
          error: message,
        });
      }
    } finally {
      stopWatchingSource();
      if (generationAbortRef.current === controller) {
        generationAbortRef.current = null;
      }
      setIsRunning(false);
      onBusyChange?.(false);
    }
  };

  return (
    <section
      className="rounded-lg border border-slate-200 bg-white p-3 space-y-3 dark:border-slate-800 dark:bg-slate-950"
      data-testid="macro-generate-document"
    >
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
        <Sparkles className="h-4 w-4" />
        Generate Document
      </div>
      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        Generate a separate output from the active source snapshot; the open
        document is not changed. Outputs appear in the queue below.
      </p>

      <label className="sr-only" htmlFor="generate-document-template">
        Generate Document Template
      </label>
      <select
        id="generate-document-template"
        aria-label="Generate Document Template"
        className="block w-full rounded-md border-slate-300 bg-white text-xs shadow-sm focus:border-blue-500 focus:ring-blue-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900"
        value={selectedGenerationId}
        onChange={(event) => handleTemplateChange(event.target.value)}
        disabled={busy}
      >
        {[...GENERATION_TEMPLATES,...savedTemplates].map((template) => (
          <option key={template.id} value={template.id}>
            {template.name}
          </option>
        ))}
      </select>

      {selectedTemplate ? (
        <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          {selectedTemplate.description}
        </p>
      ) : null}

      <p className="text-[11px] text-slate-400 dark:text-slate-500">
        {GENERATION_TEMPLATES.length+savedTemplates.length} templates available. Fields update when the template changes.
      </p>

      {selectedTemplate&&<WorkflowRuntimeVariables recipe={selectedTemplate.recipe} values={runtimeValues} disabled={busy} onChange={(key,value)=>setRuntimeValues(previous=>({...previous,[key]:value}))}/>}
      {selectedTemplate&&<WorkflowRuntimeInputs key={selectedTemplate.id} recipe={selectedTemplate.recipe} files={bindings} disabled={busy} onBind={(id,file)=>setBindings(previous=>{const next={...previous};if(file)next[id]=file.bytes;else delete next[id];return next;})}/>}
      <fieldset
        disabled={busy}
        className="m-0 space-y-3 border-0 p-0 disabled:opacity-60"
      >
        {selectedGenerationId === 'branded_cover_page' ? (
          <label className="flex flex-col gap-1.5">
            <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500">
              Brand / Header Image
            </span>
            <button
              type="button"
              className="relative flex h-24 w-full cursor-pointer items-center justify-center overflow-hidden rounded-xl border-2 border-dashed border-slate-300 bg-transparent p-0 transition-colors hover:border-blue-400 disabled:cursor-not-allowed dark:border-slate-700"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy}
            >
              {brandImageDataUrl ? (
                <img
                  src={brandImageDataUrl}
                  alt="Selected brand header"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="text-center text-xs text-slate-400">
                  <ImageIcon className="mx-auto mb-1 h-6 w-6" />
                  No image selected — using placeholder.
                </div>
              )}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => setBrandImageDataUrl(reader.result as string);
                reader.readAsDataURL(file);
              }}
            />
          </label>
        ) : null}

        {selectedTemplate?.fields.map((field) => (
          <label key={field.key} className="flex flex-col gap-1.5">
            <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500">
              {field.label}
              {field.required ? ' *' : ''}
            </span>
            <GenerationFieldControl
              field={field}
              value={generationValues[field.key] ?? resolveFieldDefault(field)}
              onChange={(value) => updateGenerationValue(field.key, value)}
            />
          </label>
        ))}

        <Button
          type="button"
          variant="ghost"
          onClick={resetGenerationValues}
          disabled={busy || !selectedTemplate}
          className="w-full justify-center text-xs"
        >
          Reset Fields
        </Button>
      </fieldset>

      <Button
        onClick={() => void generate()}
        disabled={!canGenerate}
        className="w-full justify-center bg-blue-600 text-white shadow-sm hover:bg-blue-700"
        data-testid="macro-generate-run"
      >
        {isRunning ? 'Generating…' : 'Generate PDF'}
      </Button>

      {isRunning ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() => generationAbortRef.current?.abort('User cancelled generation')}
          data-testid="macro-generate-cancel"
        >
          Cancel Generation
        </Button>
      ) : null}

      {runError ? (
        <div
          className="rounded-md border border-red-300 bg-red-50 px-2 py-1 text-xs text-red-700"
          role="alert"
        >
          {runError}
        </div>
      ) : null}

      {logs.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-xs font-medium text-slate-600 dark:text-slate-300">
            Generation details
          </summary>
          <div className="mt-2 max-h-32 space-y-1 overflow-auto rounded-md border border-slate-200 p-2 dark:border-slate-800">
            {logs.map((line, index) => (
              <div
                key={`generation-${index}-${line}`}
                className="text-xs text-slate-600 dark:text-slate-300"
              >
                {line}
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </section>
  );
};

function GenerationFieldControl({
  field,
  value,
  onChange,
}: {
  field: GenerationField;
  value: string;
  onChange: (value: string) => void;
}) {
  const baseClassName =
    'w-full rounded-md border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900';

  if (field.type === 'textarea') {
    return (
      <textarea
        className={`${baseClassName} min-h-[72px]`}
        value={value}
        required={field.required}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }

  if (field.type === 'date') {
    return (
      <input
        type="date"
        className={baseClassName}
        value={value}
        required={field.required}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }

  if (field.type === 'select') {
    return (
      <select
        className={baseClassName}
        value={value}
        required={field.required}
        onChange={(event) => onChange(event.target.value)}
      >
        {(field.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }

  return (
    <input
      type="text"
      className={baseClassName}
      value={value}
      required={field.required}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function resolveFieldDefault(field: GenerationField): string {
  const raw = field.defaultValue ?? '';
  if (
    field.type === 'date'
    && /^\{\{[a-zA-Z_][a-zA-Z0-9_]*\}\}$/.test(raw.trim())
  ) {
    return new Date().toISOString().slice(0, 10);
  }
  return raw;
}
