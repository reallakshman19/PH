import {availableOutputKeys} from '@/core/macro/resources/outputBindings';
import { WorkflowProfessionalCalloutEditor } from './WorkflowProfessionalCalloutEditor';
import { WorkflowFindTagEditor } from './WorkflowFindTagEditor';
import { WorkflowRichTextEditor } from './WorkflowRichTextEditor';
import { WorkflowPlacementEditor } from './WorkflowPlacementEditor';
import { WorkflowImageEditor } from './WorkflowImageEditor';
import React from 'react';
import type { MacroRecipe, MacroStep } from '../../../core/macro/types';
import type { ValidationResult } from '../../../core/macro/validator';
import type { MacroOpCategory, MacroOpSchema } from '../../../core/macro/schema/opSchema';
import { getMacroOpPresentation } from '../../../core/macro/schema/presentation';
import {
  getMacroStepAtPath,
  getMacroStepSchemaAtPath,
  getValidationErrorsForPath,
  type MacroStepPath,
} from '../../../core/macro/builder/recipeBuilderState';
import { MacroFieldEditor } from './MacroFieldEditor';
import { WorkflowDonorEditor, type WorkflowDonor } from './WorkflowDonorEditor';
import { MacroNestedBranchEditor } from './MacroNestedBranchEditor';

export interface MacroStepEditorProps {
  recipe: MacroRecipe;
  donors?: Record<string, WorkflowDonor>;
  onBindDonors?: (items: Record<string, WorkflowDonor>) => void;
  selectedPath: MacroStepPath | null;
  validation: ValidationResult;
  groupedSchemas: Record<MacroOpCategory, MacroOpSchema[]>;
  onPatchStep: (path: MacroStepPath, patch: Partial<MacroStep>) => void;
  onAddNestedStep: (
    conditionalPath: MacroStepPath,
    branch: 'then' | 'else',
    op: MacroStep['op'],
  ) => void;
  onSelect: (path: MacroStepPath) => void;
  onDuplicate: (path: MacroStepPath) => void;
  onRemove: (path: MacroStepPath) => void;
  onMoveUp: (path: MacroStepPath) => void;
  onMoveDown: (path: MacroStepPath) => void;
}

export function MacroStepEditor({
  recipe,
  donors = {},
  onBindDonors = () => undefined,
  selectedPath,
  validation,
  groupedSchemas,
  onPatchStep,
  onAddNestedStep,
  onSelect,
  onDuplicate,
  onRemove,
  onMoveUp,
  onMoveDown,
}: MacroStepEditorProps): React.ReactElement {
  if (!selectedPath) {
    return (
      <section aria-label="Macro step editor">
        <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>Step Editor</h2>
        <p>Select or add a step to edit fields.</p>
      </section>
    );
  }

  const step = getMacroStepAtPath(recipe, selectedPath);
  const schema = getMacroStepSchemaAtPath(recipe, selectedPath);

  if (!step || !schema) {
    return (
      <section aria-label="Macro step editor">
        <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>Step Editor</h2>
        <p role="alert" style={{ color: 'var(--writer-danger-text, #dc2626)' }}>
          Selected step was not found.
        </p>
      </section>
    );
  }

  const errors = getValidationErrorsForPath(
    {
      recipe,
      selectedPath,
      validation,
      dirty: false,
      lastError: null,
    },
    selectedPath,
  );

  const donorOperation = step.op === 'merge_files' || step.op === 'insert_pdf' || step.op === 'replace_page';
  const imageOperation = step.op === 'insert_image' || step.op === 'adjust_image' || step.op === 'add_image_header_page';
  const editableFields = schema.fields.filter((field) => field.kind !== 'macro-steps' && step.op !== 'place_isonote_batch' && !(step.op==='place_professional_callout'&&['callout','width'].includes(field.name)) && !(step.op==='place_rich_textbox'&&field.name==='content') && (!imageOperation || !['base64Image','donorFileId','imageSrc'].includes(field.name)) && (!donorOperation || !['donorFileIds', 'donorFileId', 'donorPage', 'targetPage', 'atIndex'].includes(field.name)));
  const presentation = getMacroOpPresentation(schema);

  return (
    <section aria-label="Macro step editor">
      <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>Step Editor</h2>

      <div
        style={{
          border: '1px solid var(--writer-border-strong, #cbd5e1)',
          borderRadius: 8,
          padding: 10,
          marginBottom: 12,
          background: 'var(--writer-surface-subtle, #f8fafc)',
          color: 'var(--writer-text, #0f172a)',
        }}
      >
        <strong>{presentation.label}</strong>
        <p style={{ fontSize: 12, color: 'var(--writer-text-secondary, #334155)' }}>{presentation.description}</p>
      </div>

      <label className="block text-xs"><input type="checkbox" checked={step.enabled!==false} onChange={e=>onPatchStep(selectedPath,{enabled:e.currentTarget.checked})}/> Enable this step</label>
      {(step.op==='extract_pages'||step.op==='split_pages')&&<label className="block text-xs">Output binding name (optional)<input className="w-full border rounded" value={step.outputKey??''} onChange={e=>onPatchStep(selectedPath,{outputKey:e.currentTarget.value})}/></label>}
      {donorOperation&&<label className="block text-xs">Use an earlier operation output<select className="w-full border rounded" value="" onChange={e=>{const id=e.currentTarget.value;if(!id)return;if(step.op==='merge_files')onPatchStep(selectedPath,{donorFileIds:[...step.donorFileIds.filter(ref=>ref!=='donor'),id]});else onPatchStep(selectedPath,{donorFileId:id});}}><option value="">Choose output</option>{availableOutputKeys(recipe.steps).map(id=><option key={id} value={id}>{id.slice('workflow-output:'.length)}</option>)}</select><span>Only outputs actually produced earlier in this run are available.</span></label>}
      {donorOperation && <WorkflowDonorEditor step={step} donors={donors} onBind={onBindDonors} onChange={patch => onPatchStep(selectedPath, patch)} />}
      {imageOperation && <WorkflowImageEditor step={step} donors={donors} onBind={onBindDonors} onChange={patch=>onPatchStep(selectedPath,patch)}/>}
      {(step.op==='draw_text_on_pages'||step.op==='insert_image'||step.op==='adjust_image'||step.op==='draw_redaction_box'||step.op==='place_rich_textbox'||step.op==='place_table'||step.op==='place_professional_callout')&&<WorkflowPlacementEditor step={step} onChange={patch=>onPatchStep(selectedPath,patch)}/>}
      {step.op==='place_rich_textbox'&&<WorkflowRichTextEditor key={JSON.stringify(selectedPath)} step={step} onChange={patch=>onPatchStep(selectedPath,patch)}/>}
      {step.op==='place_isonote_batch'&&<WorkflowFindTagEditor key={JSON.stringify(selectedPath)} step={step} onBind={onBindDonors} onChange={patch=>onPatchStep(selectedPath,patch)}/>}
      {step.op==='place_professional_callout'&&<WorkflowProfessionalCalloutEditor model={step.callout} onChange={callout=>onPatchStep(selectedPath,{callout,width:callout.box.width})}/>}
      {editableFields.map((field) => (
        <MacroFieldEditor
          key={field.name}
          field={field}
          value={(step as unknown as Record<string, unknown>)[field.name]}
          onChange={(value) =>
            onPatchStep(selectedPath, {
              [field.name]: value,
            } as Partial<MacroStep>)
          }
        />
      ))}

      {step.op === 'conditional' ? (
        <MacroNestedBranchEditor
          recipe={recipe}
          conditionalPath={selectedPath}
          conditionalStep={step}
          groupedSchemas={groupedSchemas}
          selectedPath={selectedPath}
          onAddNestedStep={onAddNestedStep}
          onSelect={onSelect}
          onDuplicate={onDuplicate}
          onRemove={onRemove}
          onMoveUp={onMoveUp}
          onMoveDown={onMoveDown}
        />
      ) : null}

      {errors.length > 0 ? (
        <div
          role="alert"
          style={{
            border: '1px solid var(--writer-danger-border, #fca5a5)',
            background: 'var(--writer-danger-bg, #fff1f2)',
            color: 'var(--writer-danger-text, #dc2626)',
            borderRadius: 8,
            padding: 8,
            marginTop: 10,
          }}
        >
          <strong>Step validation</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {errors.map((error) => (
              <li key={`${error.field}-${error.message}`}>
                {error.field}: {error.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
