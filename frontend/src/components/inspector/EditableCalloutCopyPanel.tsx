import { useState } from 'react';
import { v4 as uuid } from 'uuid';
import { CalloutNode } from '@/components/annotations/CalloutNode';
import { Button } from '@/components/ui/Button';
import { planEditableCalloutCopy } from '@/core/annotations/editableCalloutCopy';
import { FREE_TEXT_FONTS, freeTextFace, type FreeTextFace } from '@/core/annotations/freeTextTypography';
import { useAnnotationStore } from '@/core/annotations/store';
import type { PdfAnnotation } from '@/core/annotations/types';
import { useSessionStore } from '@/core/session/store';

export function EditableCalloutCopyPanel({ source }: { source: PdfAnnotation & { type: 'callout' } }) {
  const page = useSessionStore((state) => state.pageGraph?.pages[source.pageNumber - 1]);
  const documentKey = useSessionStore((state) => state.documentKey);
  const [preview, setPreview] = useState(false);
  const [face, setFace] = useState<FreeTextFace>(freeTextFace(source.data.fontFamily));
  const [size, setSize] = useState(String(Math.min(144, Math.max(6, source.data.fontSize ?? 12))));
  const [error, setError] = useState('');
  if (!page || !documentKey) return null;
  const plan = planEditableCalloutCopy(source, page, { face, size: Number(size) });

  const addCopy = () => {
    const session = useSessionStore.getState();
    const state = useAnnotationStore.getState();
    if (session.documentKey !== documentKey || state.activeAnnotationId !== source.id
      || state.selectedAnnotationIds.length !== 1 || !state.selectedAnnotationIds.includes(source.id)) return;
    const live = state.annotations.find((a) => a.id === source.id);
    if (live !== source || session.pageGraph?.pages[source.pageNumber - 1] !== page || !('copy' in plan)) {
      setError('The source changed. Reopen the preview before creating a copy.');
      return;
    }
    const id = uuid();
    const now = Date.now();
    state.addAnnotation({ ...plan.copy, id, createdAt: now, updatedAt: now });
    if (!useAnnotationStore.getState().annotations.some((a) => a.id === id)) {
      setError('No copy was added. The original was not changed.');
    }
  };

  return (
    <section className="space-y-2" aria-label="Editable callout copy">
      {!preview ? (
        <Button variant="secondary" size="sm" onClick={() => setPreview(true)}>Restyle as editable copy</Button>
      ) : (
        <>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Rebuilds the text and leader beside the original. Rich formatting, custom artwork and replies stay with the original.
          </p>
          <label className="block text-xs">
            Copy font
            <select value={face} onChange={(e) => setFace(e.target.value as FreeTextFace)}
              className="block w-full rounded border p-1 dark:bg-slate-800">
              {Object.entries(FREE_TEXT_FONTS).map(([value, font]) => <option value={value} key={value}>{font.label}</option>)}
            </select>
          </label>
          <label className="block text-xs">
            Copy size (pt)
            <input type="number" min={6} max={144} step="0.01" value={size}
              onChange={(e) => setSize(e.target.value)}
              className="block w-full rounded border p-1 dark:bg-slate-800" />
          </label>
          {'reason' in plan ? <p className="text-xs text-amber-700 dark:text-amber-300">{plan.reason}</p> : (() => {
            const { copy, bounds } = plan;
            const scale = Math.min(1, 148 / bounds.width, 130 / bounds.height);
            const rect = {
              x: (copy.rect.x - bounds.x) * scale,
              y: (copy.rect.y - bounds.y) * scale,
              width: copy.rect.width * scale,
              height: copy.rect.height * scale,
            };
            const anchor = copy.data.anchor;
            const knee = copy.data.knee;
            return (
              <div role="img" aria-label="Preview of the new callout and its leader"
                className="relative pointer-events-none overflow-hidden bg-white rounded border"
                style={{ width: Math.ceil(bounds.width * scale) + 2, height: Math.ceil(bounds.height * scale) + 2 }}>
                <CalloutNode annotation={{
                    ...copy,
                    rect: { ...copy.rect, x: copy.rect.x - bounds.x, y: copy.rect.y - bounds.y },
                    data: { ...copy.data, nativeOrientationAdjustment: 0 },
                  }}
                  rect={rect} scale={scale} isSelected={false}
                  anchorPoint={anchor && { x: anchor.x - bounds.x, y: anchor.y - bounds.y }}
                  kneePoint={knee ? { x: knee.x - bounds.x, y: knee.y - bounds.y } : null}
                  onSelect={() => undefined} onTransformStart={() => undefined} />
              </div>
            );
          })()}
          <p className="text-xs text-slate-600 dark:text-slate-300">The drawing is not written here. Use Download editable copy to keep a separate PDF.</p>
          {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
          <div className="flex flex-wrap gap-1">
            <Button size="sm" disabled={!('copy' in plan)} onClick={addCopy}>Add editable callout</Button>
            <Button variant="ghost" size="sm" onClick={() => { setPreview(false); setError(''); }}>Cancel</Button>
          </div>
        </>
      )}
    </section>
  );
}
