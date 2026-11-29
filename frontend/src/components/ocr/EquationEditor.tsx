/*
 * EquationEditor component.
 *
 * This stub editor allows users to manually edit or correct LaTeX
 * expressions extracted by OCR.  In preview mode we do not provide
 * real editing or validation; instead this component displays the
 * current LaTeX source and calls an optional callback when
 * changed.  A more sophisticated editor could integrate a
 * formula bar or WYSIWYG interface.
 */

import { useState, type ChangeEvent } from 'react';
import type { JSX } from 'react';

export interface EquationEditorProps {
  initialValue: string;
  value?: string;
  ariaLabel?: string;
  placeholder?: string;
  testId?: string;
  onChange?: (latex: string) => void;
}

export default function EquationEditor({
  initialValue,
  value: controlledValue,
  ariaLabel = 'LaTeX expression',
  placeholder,
  testId = 'equation-editor-textarea',
  onChange,
}: EquationEditorProps): JSX.Element {
  const [uncontrolledEdit, setUncontrolledEdit] = useState<{
    baseInitial: string;
    value: string;
  } | null>(null);

  const effectiveValue =
    controlledValue
    ?? (uncontrolledEdit?.baseInitial === initialValue ? uncontrolledEdit.value : initialValue);

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const newValue = e.target.value;
    if (controlledValue === undefined) {
      setUncontrolledEdit({
        baseInitial: initialValue,
        value: newValue,
      });
    }
    if (onChange) onChange(newValue);
  };
  return (
    <div className="doccraft-equation-editor">
      <textarea
        value={effectiveValue}
        onChange={handleChange}
        aria-label={ariaLabel}
        placeholder={placeholder}
        data-testid={testId}
        rows={3}
        cols={40}
        className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
      />
    </div>
  );
}