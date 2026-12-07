import React from 'react';
import type { MacroRecipe, MacroStep } from '../../../core/macro/types';
import type { ValidationResult } from '../../../core/macro/validator';
import { getMacroOpPresentation } from '../../../core/macro/schema/presentation';
import {
  getMacroStepSchemaAtPath,
  rootStepPath,
  type MacroStepPath,
} from '../../../core/macro/builder/recipeBuilderState';
import { MacroStepsTable } from './MacroStepsTable';

export interface MacroStepListProps {
  recipe: MacroRecipe;
  selectedPath: MacroStepPath | null;
  validation: ValidationResult;
  onSelect: (path: MacroStepPath) => void;
  onDuplicate: (path: MacroStepPath) => void;
  onReplaceOperation?: (path: MacroStepPath,op:MacroStep['op'])=>void;
  onPatchStep?: (path:MacroStepPath,patch:Partial<MacroStep>)=>void;
  onRemove: (path: MacroStepPath) => void;
  onMoveUp: (path: MacroStepPath) => void;
  onMoveDown: (path: MacroStepPath) => void;
}

export function MacroStepList({
  recipe,
  selectedPath,
  validation,
  onSelect,
  onDuplicate,
  onReplaceOperation,
  onPatchStep,
  onRemove,
  onMoveUp,
  onMoveDown,
}: MacroStepListProps): React.ReactElement {
  const [view, setView] = React.useState<'list' | 'table'>('list');

  const toggleButtons = (
    <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
      <button
        type="button"
        onClick={() => setView('list')}
        style={{
          padding: '2px 10px',
          fontSize: 12,
          borderRadius: 4,
          border: view === 'list'
            ? '1px solid var(--writer-accent-border, #2563eb)'
            : '1px solid var(--writer-border-strong, #cbd5e1)',
          background: view === 'list' ? '#2563eb' : 'var(--writer-surface-subtle, #f8fafc)',
          color: view === 'list' ? '#ffffff' : 'var(--writer-text-secondary, #334155)',
          cursor: 'pointer',
        }}
      >
        List
      </button>
      <button
        type="button"
        onClick={() => setView('table')}
        style={{
          padding: '2px 10px',
          fontSize: 12,
          borderRadius: 4,
          border: view === 'table'
            ? '1px solid var(--writer-accent-border, #2563eb)'
            : '1px solid var(--writer-border-strong, #cbd5e1)',
          background: view === 'table' ? '#2563eb' : 'var(--writer-surface-subtle, #f8fafc)',
          color: view === 'table' ? '#ffffff' : 'var(--writer-text-secondary, #334155)',
          cursor: 'pointer',
        }}
      >
        Table
      </button>
    </div>
  );

  if (recipe.steps.length === 0) {
    return (
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>Steps</h2>
          {toggleButtons}
        </div>
        {view === 'table' ? (
          <MacroStepsTable
            recipe={recipe}
            selectedPath={selectedPath}
            validation={validation}
            onSelect={onSelect}
            onReplaceOperation={onReplaceOperation}
            onPatchStep={onPatchStep}
            onDuplicate={onDuplicate}
            onRemove={onRemove}
            onMoveUp={onMoveUp}
            onMoveDown={onMoveDown}
          />
        ) : (
          <p>No workflow steps added.</p>
        )}
      </div>
    );
  }

  if (view === 'table') {
    return (
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>Steps</h2>
          {toggleButtons}
        </div>
        <MacroStepsTable
          recipe={recipe}
          selectedPath={selectedPath}
          validation={validation}
          onSelect={onSelect}
            onReplaceOperation={onReplaceOperation}
            onPatchStep={onPatchStep}
            onDuplicate={onDuplicate}
          onRemove={onRemove}
          onMoveUp={onMoveUp}
          onMoveDown={onMoveDown}
        />
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <h2 style={{ margin: 0, fontSize: 16 }}>Steps</h2>
        {toggleButtons}
      </div>

      <ol style={{ paddingLeft: 0, listStyle: 'none', display: 'grid', gap: 8 }}>
        {recipe.steps.map((step, index) => {
          const path = rootStepPath(index);
          const selected = isSamePath(selectedPath, path);
          const schema = getMacroStepSchemaAtPath(recipe, path);
          const presentation = schema ? getMacroOpPresentation(schema) : null;
          const errors = validation.errors.filter((error) =>
            error.field.startsWith(`steps.${index}`) ||
            error.stepIndex === index,
          );

          return (
            <li
              key={`${step.op}-${index}`}
              style={{
                border: selected
                  ? '2px solid var(--writer-accent-border, #2563eb)'
                  : '1px solid var(--writer-border-strong, #cbd5e1)',
                borderRadius: 8,
                padding: 10,
                background: selected
                  ? 'var(--writer-accent-bg, #eff6ff)'
                  : 'var(--writer-surface-subtle, #f8fafc)',
                color: 'var(--writer-text, #0f172a)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => onSelect(path)}
                  aria-label={`Select step ${index + 1}`}
                  style={{
                    border: 0,
                    background: 'transparent',
                    color: 'inherit',
                    padding: 0,
                    textAlign: 'left',
                    cursor: 'pointer',
                    flex: 1,
                  }}
                >
                  <strong>
                    {index + 1}. {presentation?.label ?? step.op}
                  </strong>
                  <StepSummary step={step} />
                </button>

                <div style={{ display: 'flex', gap: 4, alignItems: 'start' }}>
                  <button type="button" className="macro-builder-btn" onClick={() => onMoveUp(path)} disabled={index === 0}>
                    ↑
                  </button>
                  <button
                    type="button"
                    className="macro-builder-btn"
                    onClick={() => onMoveDown(path)}
                    disabled={index === recipe.steps.length - 1}
                  >
                    ↓
                  </button>
                  <button type="button" className="macro-builder-btn" onClick={() => onDuplicate(path)}>
                    Copy
                  </button>
                  <button type="button" className="macro-builder-btn" onClick={() => onRemove(path)}>
                    Remove
                  </button>
                </div>
              </div>

              {errors.length > 0 ? (
                <ul style={{ margin: '8px 0 0', color: 'var(--writer-danger-text, #dc2626)' }}>
                  {errors.map((error) => (
                    <li key={`${error.field}-${error.message}`}>
                      {error.field}: {error.message}
                    </li>
                  ))}
                </ul>
              ) : null}

              {step.op === 'conditional' ? (
                <NestedConditionalSummary step={step} />
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function StepSummary({ step }: { step: MacroStep }): React.ReactElement {
  if ('selector' in step && step.selector) {
    return (
      <div style={{ fontSize: 12, color: 'var(--writer-text-secondary, #334155)' }}>
        selector: {step.selector.mode}
      </div>
    );
  }

  if (step.op === 'merge_files') {
    return (
      <div style={{ fontSize: 12, color: 'var(--writer-text-secondary, #334155)' }}>
        donors: {step.donorFileIds.join(', ')}
      </div>
    );
  }

  if (step.op === 'apply_template_vars') {
    return (
      <div style={{ fontSize: 12, color: 'var(--writer-text-secondary, #334155)' }}>
        vars: {Object.keys(step.vars).join(', ')}
      </div>
    );
  }

  return (
    <div style={{ fontSize: 12, color: 'var(--writer-text-secondary, #334155)' }}>
      configured
    </div>
  );
}

function NestedConditionalSummary({
  step,
}: {
  step: Extract<MacroStep, { op: 'conditional' }>;
}): React.ReactElement {
  return (
    <div style={{ marginTop: 8, fontSize: 12, color: 'var(--writer-text-secondary, #334155)' }}>
      then: {step.then.length} step(s)
      {step.else ? `, else: ${step.else.length} step(s)` : ''}
    </div>
  );
}

function isSamePath(
  a: MacroStepPath | null,
  b: MacroStepPath,
): boolean {
  if (!a) return false;

  return (
    a.branch === b.branch &&
    a.index === b.index &&
    a.parentPath.length === b.parentPath.length &&
    a.parentPath.every((value, index) => value === b.parentPath[index])
  );
}
