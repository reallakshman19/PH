import { useMemo } from 'react';
import type { PdfAnnotation } from '@/core/annotations/types';
import { getCanvasShapePoints } from '@/core/cad-modeling/canvasPresentation';

export function CadShapePreview({ shapes, pipes, onChoosePdfRegion }: { shapes: PdfAnnotation[]; pipes?:PdfAnnotation[]; onChoosePdfRegion?:()=>void }) {
  const pages = useMemo(() => {
    const grouped = new Map<number, Array<{ id: string; pipe:boolean; points: ReturnType<typeof getCanvasShapePoints> }>>();
    const pipeIds=new Set(pipes?.map(item=>item.id));
    for (const shape of [...shapes,...(pipes??[])]) {
      const points = getCanvasShapePoints(shape);
      if (!points.length || !points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y))) continue;
      const items = grouped.get(shape.pageNumber) ?? [];
      items.push({ id: shape.id, pipe:pipeIds.has(shape.id), points });
      grouped.set(shape.pageNumber, items);
    }
    return Array.from(grouped, ([page, items]) => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const { points } of items) {
        for (const { x, y } of points) {
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
      }
      const padding = 0.05 * Math.max(20, maxX - minX, maxY - minY);
      return { page, items, bounds: [minX - padding, minY - padding, maxX - minX + 2 * padding, maxY - minY + 2 * padding].join(' ') };
    }).sort((a, b) => a.page - b.page);
  }, [shapes,pipes]);
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3 text-sm text-slate-700 dark:text-slate-200">
      {!pages.length && <div className="space-y-2">
        <p role="status">No 2D drawing geometry is loaded. Choose a PDF region to convert it, or open a drawing.</p>
        {onChoosePdfRegion && <button type="button" className="rounded border px-2 py-1" onClick={onChoosePdfRegion}>Choose PDF region</button>}
      </div>}
      {pages.map(({ page, items, bounds }) => (
        <figure key={page} className="mb-3 rounded border border-slate-300 bg-white p-2 dark:border-slate-700 dark:bg-slate-900">
          <figcaption>
            Page {page} · {countGeometry(items.filter(item => !item.pipe).length, 'CAD outline')}
            {' · '}{countGeometry(items.filter(item => item.pipe).length, 'pipe run')}
          </figcaption>
          <svg role="img" aria-label={items.some(item=>item.pipe)?`2D geometry from page ${page}`:`CAD outlines from page ${page}`} viewBox={bounds} className="h-[min(50vh,420px)] w-full text-sky-700 dark:text-sky-300">
            {items.map(({ id, pipe, points }) => (
              <polyline key={id} points={points.map(({ x, y }) => `${x},${y}`).join(' ')} fill="none" stroke="currentColor" data-geometry-kind={pipe?"pipe-run":"cad-outline"} className={pipe?"text-emerald-700 dark:text-emerald-300":undefined} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
        </figure>
      ))}
    </div>
  );
}

function countGeometry(count: number, singular: string): string { return count + ' ' + singular + (count === 1 ? '' : 's'); }
