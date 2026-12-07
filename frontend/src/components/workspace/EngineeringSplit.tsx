import { useRef, useState, type CSSProperties, type ReactNode } from 'react';

const MIN = 35;
const MAX = 65;
const clamp = (value: number) => Math.min(MAX, Math.max(MIN, value));

export function EngineeringSplit({ pdf, engineering, showPdfOnNarrow, focus, pdfLabel = 'Normal PDF' }: {
  pdf: ReactNode;
  engineering: ReactNode;
  showPdfOnNarrow: boolean;
  focus?: 'pdf' | 'canvas';
  pdfLabel?: string;
}) {
  const layout = useRef<HTMLDivElement>(null);
  const [percent, setPercent] = useState(55);
  const split = engineering !== null && !focus;
  return (
    <div className="@container relative h-full min-h-0 min-w-0">
      <div ref={layout} className="relative flex h-full min-w-0 overflow-hidden"
        data-testid="pdf-engineering-layout" style={{ '--pdf-pane-width': `${percent}%` } as CSSProperties}>
        <div id="normal-pdf-pane" aria-label={pdfLabel} role="region"
          inert={focus==='canvas'}
          className={`relative min-h-0 min-w-0 ${focus==='canvas'?'invisible':''} ${split
            ? `w-full @[40rem]:w-[var(--pdf-pane-width)] @[40rem]:shrink-0 ${showPdfOnNarrow ? '' : 'invisible @[40rem]:visible'}`
            : 'w-full'}`}>
          {pdf}
        </div>
        {engineering !== null && <>
          {split&&<div role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Resize PDF and Canvas panes"
            aria-controls="normal-pdf-pane" aria-valuemin={MIN} aria-valuemax={MAX} aria-valuenow={percent}
            className="z-10 hidden w-2 shrink-0 cursor-col-resize touch-none border-x bg-slate-200 focus-visible:bg-blue-400 dark:border-slate-700 dark:bg-slate-800 @[40rem]:block"
            onKeyDown={event => {
              const value = event.key === 'ArrowLeft' ? percent - 3 : event.key === 'ArrowRight' ? percent + 3
                : event.key === 'Home' ? MIN : event.key === 'End' ? MAX : null;
              if (value != null) { event.preventDefault(); setPercent(clamp(value)); }
            }}
            onPointerDown={event => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              event.currentTarget.focus();
            }}
            onPointerMove={event => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
              const bounds = layout.current?.getBoundingClientRect();
              if (bounds?.width) setPercent(clamp(Math.round((event.clientX - bounds.left) * 100 / bounds.width)));
            }} /> }
          <div id="engineering-workspace-pane" hidden={!split} inert={!split} style={!split?{display:'none'}:undefined} className={`absolute inset-0 min-h-0 min-w-0 overflow-hidden
            @[40rem]:static @[40rem]:block @[40rem]:flex-1 ${showPdfOnNarrow ? 'hidden' : ''}`}>
            {engineering}
          </div>
        </>}
      </div>
    </div>
  );
}
