import {holdWorkflowDraftLease} from '@/core/macro/resources/workflowAssetLease';
import { WorkflowPreviewSource } from './WorkflowPreviewSource';
import { MacroFieldEditor } from './MacroFieldEditor';
import { WorkflowRuntimeVariables } from './WorkflowRuntimeVariables';
import { withRuntimeVariables } from '@/core/macro/runtimeVariables';
import { persistBoundWorkflowResources } from '@/core/macro/resources/persistBindings';
import { exportWorkflowPackage, importWorkflowPackage } from '@/core/macro/resources/workflowPackage';
import { downloadBlob } from '@/core/document/download';
import { WorkflowRuntimeInputs } from './WorkflowRuntimeInputs';
import React, { useMemo, useState } from 'react';
import type { MacroRecipe, MacroStep } from '../../../core/macro/types';
import {
  addMacroStep,
  createMacroRecipeBuilderState,
  duplicateMacroStep,
  exportBuilderRecipeJson,
  importBuilderRecipeJson,
  moveMacroStep,
  removeMacroStep,
  replaceMacroStep,
  setRecipeIdentity,
  updateMacroStep,
  type MacroRecipeBuilderState,
  type MacroStepPath,
} from '../../../core/macro/builder/recipeBuilderState';
import {
  getCreatableMacroOpSchemas,
  buildDefaultStep,
  type MacroOpCategory,
  type MacroOpSchema,
} from '../../../core/macro/schema/opSchema';
import { upsertCustomMacroRecipe } from '../../../core/macro/recipes/recipeStorage';
import { MacroStepPalette } from './MacroStepPalette';
import { MacroStepList } from './MacroStepList';
import { MacroValidationPanel } from './MacroValidationPanel';
import { MacroRecipeImportExport } from './MacroRecipeImportExport';
import { MacroStepEditor } from './MacroStepEditor';
import { getChildParentPath } from './macroPathUtils';
import { MacroBuilderExecutionPanel } from './MacroBuilderExecutionPanel';
import type { WorkflowDonor } from './WorkflowDonorEditor';
import './MacroRecipeBuilder.css';

export interface MacroRecipeBuilderProps {
  initialRecipe?: MacroRecipe;
  onChange?: (recipe: MacroRecipe) => void;
  onSave?: (recipe: MacroRecipe) => void;
  onClose?: () => void;
}

export function MacroRecipeBuilder({
  initialRecipe,
  onChange,
  onSave,
  onClose,
}: MacroRecipeBuilderProps): React.ReactElement {
  const [state, setState] = useState<MacroRecipeBuilderState>(() =>
    createMacroRecipeBuilderState(initialRecipe),
  );

  const [exportText, setExportText] = useState('');
  const [runtimeValues,setRuntimeValues]=useState<Record<string,string>>({});
  const [storageMessage,setStorageMessage]=useState('');
  const [packageBusy,setPackageBusy]=useState(false);
  const [donors, setDonors] = useState<Record<string, WorkflowDonor>>({});
  const groupedSchemas = useGroupedSchemas();
  React.useEffect(()=>holdWorkflowDraftLease(),[]);

  function commit(next: MacroRecipeBuilderState): void {
    setState(next);
    onChange?.(next.recipe);
  }

  function handleIdentityChange(patch: {
    id?: string;
    name?: string;
    dryRun?: boolean;
  }): void {
    commit(setRecipeIdentity(state, patch));
  }

  function handleAddStep(op: MacroStep['op']): void {
    commit(addMacroStep(state, op));
  }

  function handleAddNestedStep(
    conditionalPath: MacroStepPath,
    branch: 'then' | 'else',
    op: MacroStep['op'],
  ): void {
    commit(addMacroStep(state, op, {
      target: {
        parentPath: getChildParentPath(conditionalPath),
        branch,
      },
    }));
  }

  function handleSelect(path: MacroStepPath): void {
    setState({
      ...state,
      selectedPath: path,
    });
  }

  function handleDuplicate(path: MacroStepPath): void {
    commit(duplicateMacroStep(state, path));
  }

  function handleRemove(path: MacroStepPath): void {
    commit(removeMacroStep(state, path));
  }

  function handleMoveUp(path: MacroStepPath): void {
    if (path.index <= 0) return;

    commit(moveMacroStep(state, path, {
      ...path,
      index: path.index - 1,
    }));
  }

  function handleMoveDown(path: MacroStepPath): void {
    const listLength = getStepListLengthForPath(state.recipe.steps, path);

    if (path.index >= listLength - 1) return;

    commit(moveMacroStep(state, path, {
      ...path,
      index: path.index + 1,
    }));
  }

  function handlePatchStep(path: MacroStepPath, patch: Partial<MacroStep>): void {
    commit(updateMacroStep(state, path, patch));
  }

  function handleExport(): void {
    try{setExportText(exportBuilderRecipeJson({...state,recipe:{...state.recipe,draft:!state.validation.valid}}));setStorageMessage('');}catch(error){setStorageMessage(String(error));}
  }

  function handleImport(jsonText: string): void {
    const imported = importBuilderRecipeJson(jsonText);

    setExportText(jsonText);
    if(imported.lastError){commit({...state,lastError:'Import not applied; current workflow retained. '+imported.lastError});return;}
    setDonors({});setRuntimeValues({});commit(imported);
  }

  function handleSave(): void {
    try{
      const recipe={...state.recipe,id:state.recipe.id.trim()||crypto.randomUUID(),name:state.recipe.name.trim()||'Untitled workflow',draft:!state.validation.valid};
      upsertCustomMacroRecipe(recipe);
      onSave?.(recipe);setStorageMessage(recipe.draft?'Draft saved with configuration warnings.':onSave?'':'Workflow saved.');
      commit({...state,recipe});
    }catch(error){setStorageMessage('Could not save workflow. Current draft retained. '+String(error));}
  }

  return (
    <section
      data-macro-builder="true"
      className="macro-recipe-builder"
      aria-label="Workflow builder"
    >
      <aside
        aria-label="Macro operation palette"
        style={{
          border: '1px solid var(--writer-border, #e2e8f0)',
          borderRadius: 8,
          padding: 12,
          background: 'var(--writer-surface, #ffffff)',
          color: 'var(--writer-text, #0f172a)',
        }}
      >
        <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>Workflow Builder</h2>

        <label style={{ display: 'block', marginBottom: 12 }}>
          <span style={{ display: 'block', fontSize: 12, color: 'var(--writer-text-muted, #64748b)' }}>Workflow Name</span>
          <input
            aria-label="Workflow Name"
            value={state.recipe.name}
            onChange={(event) => handleIdentityChange({ name: event.currentTarget.value })}
            style={inputStyle}
          />
        </label>

        <MacroStepPalette
          groupedSchemas={groupedSchemas}
          onAddStep={handleAddStep}
        />
      </aside>

      <main
        aria-label="Macro step list"
        style={{
          border: '1px solid var(--writer-border, #e2e8f0)',
          borderRadius: 8,
          padding: 12,
          background: 'var(--writer-surface, #ffffff)',
          color: 'var(--writer-text, #0f172a)',
        }}
      >
        <MacroStepList
          recipe={state.recipe}
          selectedPath={state.selectedPath}
          validation={state.validation}
          onSelect={handleSelect}
          onDuplicate={handleDuplicate}
          onReplaceOperation={(path,op)=>commit(replaceMacroStep(state,path,buildDefaultStep(op)))}
          onPatchStep={handlePatchStep}
          onRemove={handleRemove}
          onMoveUp={handleMoveUp}
          onMoveDown={handleMoveDown}
        />
      </main>

      <aside
        aria-label="Macro recipe actions"
        style={{
          border: '1px solid var(--writer-border, #e2e8f0)',
          borderRadius: 8,
          padding: 12,
          background: 'var(--writer-surface, #ffffff)',
          color: 'var(--writer-text, #0f172a)',
        }}
      >
        <WorkflowPreviewSource recipe={withRuntimeVariables(state.recipe,runtimeValues)} path={state.selectedPath} donors={donors}>
        <MacroStepEditor
          recipe={state.recipe}
          selectedPath={state.selectedPath}
          validation={state.validation}
          groupedSchemas={groupedSchemas}
          donors={donors}
          onBindDonors={(items) => setDonors(previous => ({ ...previous, ...items }))}
          onPatchStep={handlePatchStep}
          onAddNestedStep={handleAddNestedStep}
          onSelect={handleSelect}
          onDuplicate={handleDuplicate}
          onRemove={handleRemove}
          onMoveUp={handleMoveUp}
          onMoveDown={handleMoveDown}
        />
        </WorkflowPreviewSource>

        <hr style={{ margin: '12px 0', border: 0, borderTop: '1px solid var(--writer-border, #e2e8f0)' }} />

        <MacroValidationPanel validation={state.validation} />
        <label className="block text-xs">Page target recovery after incomplete operations
          <select className="block w-full" value={state.recipe.pageTargetRecovery ?? 'skip-uncertain'} onChange={event=>commit({...state,recipe:{...state.recipe,pageTargetRecovery:event.currentTarget.value as MacroRecipe['pageTargetRecovery']}})}>
            <option value="skip-uncertain">Skip uncertain targets; continue independent operations</option>
            <option value="use-current-document">Use current document page positions with warning</option>
          </select>
        </label>

        <label className="block text-xs">Editable object recovery
          <select className="block w-full" value={state.recipe.editableFallback ?? 'visible'} onChange={event=>commit({...state,recipe:{...state.recipe,editableFallback:event.currentTarget.value as MacroRecipe['editableFallback']}})}>
            <option value="visible">Use visible PDF representation with warning</option>
            <option value="skip">Skip affected editable operation; preserve source</option>
          </select>
        </label>
        <label className="block text-xs">PDF mutation execution
          <select className="block w-full" value={state.recipe.pdfMutationMode??'worker'} onChange={event=>commit({...state,recipe:{...state.recipe,pdfMutationMode:event.currentTarget.value as MacroRecipe['pdfMutationMode']}})}>
            <option value="worker">Shared parsed PDF worker</option><option value="main">Shared main-thread session</option><option value="legacy">Compatibility adapter (one operation at a time)</option>
          </select>
        </label>
        <label className="block text-xs">If PDF worker is unavailable
          <select className="block w-full" value={state.recipe.pdfWorkerRecovery??'main'} onChange={event=>commit({...state,recipe:{...state.recipe,pdfWorkerRecovery:event.currentTarget.value as MacroRecipe['pdfWorkerRecovery']}})}>
            <option value="main">Continue using shared session with warning</option><option value="legacy">Continue using compatibility adapter with warning</option>
          </select>
        </label>
        <label className="block text-xs">PDF checkpoint serialization
          <select className="block w-full" value={state.recipe.pdfCheckpointMode??'incremental'} onChange={event=>commit({...state,recipe:{...state.recipe,pdfCheckpointMode:event.currentTarget.value as MacroRecipe['pdfCheckpointMode']}})}>
            <option value="incremental">Incremental where compatible; full for removal/replacement/copies</option><option value="full">Full native checkpoints</option>
          </select>
        </label>
        <label className="block text-xs">Compatible edits per recoverable PDF checkpoint (1 = individual)<input className="block w-full" type="number" min={1} value={state.recipe.pdfDeferredGroupSize??8} onChange={event=>commit({...state,recipe:{...state.recipe,pdfDeferredGroupSize:Math.max(1,Number(event.currentTarget.value)||1)}})}/></label>
        <WorkflowRuntimeInputs recipe={state.recipe} files={Object.fromEntries(Object.entries(donors).map(([id,item])=>[id,item.bytes]))} onBind={(id,item)=>setDonors(previous=>{const next={...previous};if(item)next[id]=item;else delete next[id];return next;})}/>
        <details className="text-xs border rounded p-2"><summary>Configure runtime variable defaults</summary><MacroFieldEditor field={{name:'runtimeVariables',label:'Variable defaults',kind:'variable-table'}} value={state.recipe.runtimeVariables??{}} onChange={value=>{setRuntimeValues({});commit({...state,recipe:{...state.recipe,runtimeVariables:value as Record<string,string>}});}}/><p>Use variable names in double curly braces in text fields or in conditional comparisons.</p></details>
        <WorkflowRuntimeVariables recipe={state.recipe} values={runtimeValues} onChange={(key,value)=>setRuntimeValues(previous=>({...previous,[key]:value}))}/>
        <MacroBuilderExecutionPanel
          recipe={withRuntimeVariables(state.recipe,runtimeValues)}
          validationValid={state.validation.valid}
          donorFiles={Object.fromEntries(Object.entries(donors).map(([id, item]) => [id, item.bytes]))}
        />

        <div style={{ display: 'flex', gap: 8, margin: '12px 0', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="macro-builder-btn-primary"
            onClick={handleSave}
          >
            {state.validation.valid?'Save Workflow':'Save Draft'}
          </button>
          {onClose ? (
            <button type="button" className="macro-builder-btn" onClick={onClose}>
              Close
            </button>
          ) : null}
        </div>

        <div className="space-y-2 text-xs">
          <button type="button" className="macro-builder-btn" disabled={packageBusy||Object.keys(donors).length===0} onClick={async()=>{setPackageBusy(true);try{const result=await persistBoundWorkflowResources(state.recipe,donors);setDonors(result.bindings);commit(createMacroRecipeBuilderState(result.recipe));setStorageMessage([result.saved+' bound resource(s) retained in browser storage. Save the workflow to retain the updated references.',...result.warnings].join(' '));}catch(error){setStorageMessage(String(error));}finally{setPackageBusy(false);}}}>Keep bound files in browser storage</button>
          <button type="button" className="macro-builder-btn" disabled={packageBusy} onClick={async()=>{setPackageBusy(true);try{const result=await exportWorkflowPackage({...state.recipe,draft:!state.validation.valid},Object.fromEntries(Object.entries(donors).map(([id,item])=>[id,item.bytes])));downloadBlob(new Blob([Uint8Array.from(result.bytes).buffer],{type:'application/zip'}),(state.recipe.name.replace(/[^a-z0-9_-]+/gi,'-')||'workflow')+'.workflow.zip');setStorageMessage(['Workflow ZIP download initiated.',...result.warnings].join(' '));}catch(error){setStorageMessage(String(error));}finally{setPackageBusy(false);}}}>Export workflow ZIP</button>
          <label className="block">Import workflow ZIP <input type="file" accept=".zip" disabled={packageBusy} onChange={async e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(!file)return;setPackageBusy(true);try{const result=await importWorkflowPackage(new Uint8Array(await file.arrayBuffer()));setDonors(result.files);setRuntimeValues({});commit(createMacroRecipeBuilderState(result.recipe));setStorageMessage(['Workflow imported; bundled files available for this session.',...result.warnings].join(' '));}catch(error){setStorageMessage('Import not applied. '+String(error));}finally{setPackageBusy(false);}}}/></label>
          {storageMessage&&<p role="status">{storageMessage}</p>}
        </div>
        <details
          style={{
            marginTop: 12,
            border: '1px solid var(--writer-border, #e2e8f0)',
            borderRadius: 8,
            padding: 8,
          }}
          data-testid="macro-builder-advanced"
        >
          <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13 }}>
            Advanced
          </summary>

          <div style={{ marginTop: 10 }}>
            <label style={{ display: 'block', marginBottom: 8 }}>
              <span style={{ display: 'block', fontSize: 12, color: 'var(--writer-text-muted, #64748b)' }}>Workflow ID</span>
              <input
                aria-label="Workflow ID"
                value={state.recipe.id}
                onChange={(event) => handleIdentityChange({ id: event.currentTarget.value })}
                style={inputStyle}
              />
            </label>

            <button type="button" className="macro-builder-btn" onClick={handleExport}>
              View recipe source
            </button>

            <div style={{ marginTop: 8 }}>
              <MacroRecipeImportExport
                exportText={exportText}
                onExportTextChange={setExportText}
                onImport={handleImport}
              />
            </div>
          </div>
        </details>

        {state.lastError ? (
          <p role="alert" style={{ color: 'var(--writer-danger-text, #dc2626)' }}>
            {state.lastError}
          </p>
        ) : null}
      </aside>
    </section>
  );
}

function useGroupedSchemas(): Record<MacroOpCategory, MacroOpSchema[]> {
  return useMemo(() => {
    const grouped: Record<MacroOpCategory, MacroOpSchema[]> = {
      page: [],
      document: [],
      content: [],
      logic: [],
    };

    for (const schema of getCreatableMacroOpSchemas()) {
      grouped[schema.category].push(schema);
    }

    return grouped;
  }, []);
}

function getStepListLengthForPath(
  rootSteps: MacroStep[],
  path: MacroStepPath,
): number {
  if (path.branch === 'root') {
    return rootSteps.length;
  }

  const parent = resolveStepByParentPath(rootSteps, path.parentPath);

  if (!parent || parent.op !== 'conditional') {
    return 0;
  }

  return path.branch === 'then'
    ? parent.then.length
    : parent.else?.length ?? 0;
}

function resolveStepByParentPath(
  rootSteps: MacroStep[],
  parentPath: Array<number | 'then' | 'else'>,
): MacroStep | null {
  if (parentPath.length === 0) return null;

  let list = rootSteps;
  let current: MacroStep | null = null;

  for (const token of parentPath) {
    if (typeof token === 'number') {
      current = list[token] ?? null;
      continue;
    }

    if (!current || current.op !== 'conditional') {
      return null;
    }

    list = token === 'then'
      ? current.then
      : current.else ?? [];
  }

  return current;
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  border: '1px solid var(--writer-border-strong, #cbd5e1)',
  background: 'var(--writer-surface-subtle, #f8fafc)',
  color: 'var(--writer-text, #0f172a)',
  borderRadius: 6,
  padding: '6px 8px',
};