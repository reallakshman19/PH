import { useEffect, useRef, useState } from 'react';
import { renderToSvg } from '@/adapters/equation/MathJaxAdapter';
import { Button } from '@/components/ui/Button';
import { readNativeTableFormula, type VerifiedTableNativeSource } from '@/core/ocr/verified-table/verifiedTableNativeSource';
import type { PdfRect } from '@/core/writer-v2/types';
import EquationEditor from './EquationEditor';

type FormulaState =
  | { kind: 'idle' | 'loading' | 'unsupported' | 'error' }
  | { kind: 'ready'; latex: string; preview: string | null };

export function NativeTableFormulaReview({ source, cellRect, disabled, isCurrent, onApply }: {
  source: VerifiedTableNativeSource;
  cellRect: PdfRect;
  disabled: boolean;
  isCurrent: () => boolean;
  onApply: (value: string) => void;
}) {
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<FormulaState>({ kind: 'idle' });
  const [edit, setEdit] = useState<string | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  const read = async () => {
    if (disabled || active.current || !isCurrent()) return;
    const controller = new AbortController();
    active.current = controller;
    setState({ kind: 'loading' });
    setEdit(null);
    try {
      const latex = await readNativeTableFormula(source, cellRect, controller.signal);
      const preview = latex ? await renderToSvg(latex).catch(() => null) : null;
      if (controller.signal.aborted || !isCurrent()) return;
      setState(latex ? { kind: 'ready', latex, preview } : { kind: 'unsupported' });
    } catch {
      if (!controller.signal.aborted && isCurrent()) setState({ kind: 'error' });
    } finally {
      if (active.current === controller) active.current = null;
    }
  };

  return (
    <div className="space-y-2">
      <Button size="sm" variant="secondary" disabled={disabled || state.kind === 'loading'} onClick={() => void read()}>
        Draft formula from PDF text
      </Button>
      {state.kind === 'loading' && <p role="status">Reading PDF text…</p>}
      {state.kind === 'unsupported' && <p role="status">This cell has no verified scientific notation in its PDF text.</p>}
      {state.kind === 'error' && <p role="alert">Could not read the cell’s PDF text.</p>}
      {state.kind === 'ready' && (
        <div className="space-y-2" aria-label="Native formula draft" role="group">
          {state.preview && (
            <div aria-label="Original formula draft preview" role="img"
              dangerouslySetInnerHTML={{ __html: state.preview }} />
          )}
          <code className="block break-all">{state.latex}</code>
          {edit !== null && (
            <EquationEditor initialValue={state.latex} value={edit} onChange={setEdit}
              ariaLabel="Edit formula draft" testId="native-formula-draft-editor" />
          )}
          <div className="flex flex-wrap gap-2">
            {edit === null && (
              <Button size="sm" variant="secondary" disabled={disabled} onClick={() => setEdit(state.latex)}>
                Edit formula
              </Button>
            )}
            <Button size="sm" variant="secondary" disabled={disabled || !(edit ?? state.latex).trim()} onClick={() => {
              if (isCurrent()) onApply(edit ?? state.latex);
            }}>
              Use formula draft
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
