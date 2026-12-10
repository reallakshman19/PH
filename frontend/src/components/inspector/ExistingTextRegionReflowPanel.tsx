import { useEffect, useMemo, useRef, useState } from 'react';
import { checkExistingTextCapability } from '@/adapters/pdf-text/existingTextAnalysisClient';
import type { ExistingTextUiCapability } from '@/adapters/pdf-text/PdfLibExistingTextUiEvaluation';
import { Button } from '@/components/ui/Button';
import { commitExistingTextDraft } from '@/core/existing-text/commitExistingTextDraft';
import { findParagraphForSpan } from '@/core/existing-text/paragraphClusterer';
import type { ExistingTextSpan } from '@/core/existing-text/types';
import { useToastStore } from '@/core/toast/store';

export function ExistingTextRegionReflowPanel({ span, pageSpans, pdfBytes, draft, disabled }: {
  span: ExistingTextSpan;
  pageSpans: readonly ExistingTextSpan[];
  pdfBytes: Uint8Array;
  draft: string;
  disabled: boolean;
}) {
  const paragraph = useMemo(() => findParagraphForSpan(span, pageSpans), [span, pageSpans]);
  const canSelectParagraph = paragraph.lines.length >= 2 && paragraph.lines.length <= 8;
  const [opened, setOpened] = useState(false);
  const [wholeParagraph, setWholeParagraph] = useState(false);
  const [text, setText] = useState(draft || span.text);
  const [width, setWidth] = useState(String(Math.ceil(span.advanceWidthPt + 18)));
  const [height, setHeight] = useState(String(Math.ceil(span.fontSizePt * 4)));
  const [proof, setProof] = useState<Extract<ExistingTextUiCapability, { status: 'reflow-proved' }> | null>(null);
  const [problem, setProblem] = useState('');
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const check = useRef<AbortController | null>(null);
  const applyInFlight = useRef(false);
  const toast = useToastStore(state => state.addToast);
  useEffect(() => () => check.current?.abort(), []);
  function clear() {
    check.current?.abort(); check.current = null; setChecking(false); setProblem(''); setProof(null);
  }
  const rows = wholeParagraph ? paragraph.lines.map(line => line.span) : [span];
  const first = rows[0];
  async function preview() {
    clear();
    const controller = new AbortController();
    check.current = controller; setChecking(true);
    try {
      const result = await checkExistingTextCapability({
        pdfBytes, currentRevisionId: first.revisionId, span: first, replacementText: text,
        regionReflow: { widthPt: Number(width), heightPt: Number(height), followingRows: rows.slice(1) },
        signal: controller.signal,
      });
      if (check.current !== controller) return;
      if (result.status === 'reflow-proved') setProof(result);
      else setProblem(result.status === 'unavailable' ? result.reasons.join(' ') : 'Native reflow is not resolved; Apply can retain an editable correction.');
    } catch (error) {
      if (!controller.signal.aborted) setProblem(error instanceof Error ? error.message : 'Preview failed.');
    } finally {
      if (check.current === controller) { check.current = null; setChecking(false); }
    }
  }
  async function apply() {
    if (applyInFlight.current || disabled || !text.trim()) return;
    applyInFlight.current = true; setApplying(true);
    try {
      const result = await commitExistingTextDraft({
        pdfBytes, currentRevisionId: first.revisionId, span: first, replacementText: text,
        regionReflow: { widthPt: Number(width), heightPt: Number(height), followingRows: rows.slice(1) },
      }, proof);
      toast({ type: result.strategy === 'editable-correction' ? 'info' : 'success',
        title: result.strategy === 'editable-correction' ? 'Editable region correction saved' : 'Text region reflowed',
        message: result.message });
      setOpened(false); clear();
    } catch (error) {
      setProof(null); setProblem(error instanceof Error ? error.message : 'The text region was not changed.');
    } finally { applyInFlight.current = false; setApplying(false); }
  }
  if (span.editability !== 'native-replacement-candidate') return null;
  const locked = disabled || applying;
  return (
    <div className="rounded-md border border-slate-200 p-2 dark:border-slate-800">
      <Button size="sm" variant="ghost" aria-expanded={opened} disabled={locked} onClick={() => {
        if (opened) clear(); else setText(draft || span.text);
        setOpened(!opened);
      }}>Reflow selected text</Button>
      {opened && (
        <div className="mt-2 space-y-2 text-xs" data-testid="explicit-reflow-panel">
          <p>Try Widen text if the edit should stay on one line. To wrap it, choose space to the right and below the source.</p>
          {canSelectParagraph && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={wholeParagraph} disabled={locked} onChange={event => {
                const next = event.target.checked;
                setWholeParagraph(next);
                setText(next ? paragraph.lines.map(line => line.text).join('\n') : draft || span.text);
                if (next) {
                  setWidth(String(Math.ceil(paragraph.boundsPt.width + 18)));
                  setHeight(String(Math.ceil(paragraph.boundsPt.height + span.fontSizePt * 2)));
                } else {
                  setWidth(String(Math.ceil(span.advanceWidthPt + 18)));
                  setHeight(String(Math.ceil(span.fontSizePt * 4)));
                }
                clear();
              }} /> Use suggested paragraph ({paragraph.lines.length} lines)
            </label>
          )}
          <div className="grid grid-cols-2 gap-2">
            <label>Width (pt)<input className="document-review-field w-full border px-1" type="number" min="12" max="1200" value={width} disabled={locked} onChange={e => { setWidth(e.target.value); clear(); }} /></label>
            <label>Height (pt)<input className="document-review-field w-full border px-1" type="number" min="12" max="1200" value={height} disabled={locked} onChange={e => { setHeight(e.target.value); clear(); }} /></label>
          </div>
          <label className="block">Reflow text<textarea className="document-review-field block w-full border px-1" rows={3} value={text}
            maxLength={4000} disabled={locked} onChange={e => { setText(e.target.value); clear(); }} /></label>
          <Button size="sm" onClick={() => void apply()} disabled={locked || checking || !text.trim()}>Apply reflow</Button>
          <Button size="sm" variant="secondary" onClick={() => void preview()} disabled={locked || checking || !text.trim()}>Preview reflow</Button>
          {checking && <p role="status">Checking the box against page content…</p>}
          {problem && <p role="alert" className="text-rose-700 dark:text-rose-300">{problem}</p>}
          {proof && (
            <div className="space-y-2" data-testid="explicit-reflow-preview">
              <p>{proof.preview.lines.length} lines · {proof.preview.font} · {proof.preview.fontSizePt.toFixed(1)} pt · black</p>
              {proof.preview.spacedAroundPaint && <p>Line spacing increased to keep nearby PDF marks in place.</p>}
              <svg className="w-full max-h-52 border bg-white" viewBox={`0 0 ${proof.preview.widthPt} ${proof.preview.heightPt}`} aria-label="Preview of the wrapped text">
                {proof.preview.lines.map((line, i) => (
                  <text key={i} x={line.leftPt} y={line.baselineFromTopPt} fill="black" fontSize={proof.preview.fontSizePt}
                    fontFamily={proof.preview.font.startsWith('Times') ? 'serif' : proof.preview.font.startsWith('Courier') ? 'monospace' : 'Arial, sans-serif'}
                    fontWeight={proof.preview.font.includes('Bold') ? 'bold' : 'normal'}
                    fontStyle={/Italic|Oblique/.test(proof.preview.font) ? 'italic' : 'normal'}>{line.text}</text>
                ))}
              </svg>
              {proof.preview.warnings?.map((warning, index) => <p key={index} role="status">{warning}</p>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
