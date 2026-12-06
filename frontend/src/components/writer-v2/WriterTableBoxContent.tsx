import { layoutWriterCellText } from '@/core/writer-v2/table-pro/writerTableRichText';
import type { WriterTableResolvedCell } from '@/core/writer-v2/table-pro/writerTableVisualStyles';
import type { FontMetrics } from '../../../packages/table-pro/src/document-layout.js';
import React from 'react';
import { useWriterTableCellDraft, withWriterTableCellDraft } from './writerTableCellDraft';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import type { WriterTableSelection } from '@/core/writer-v2/table-pro/writerTableSelection';
import {
  buildWriterTableVisualModel,
  writerTableCellStyleToCss,
} from '@/core/writer-v2/table-pro/writerTableVisualStyles';

let measureContext: CanvasRenderingContext2D | null | undefined;
const browserMetrics: FontMetrics = {
  width(text, run) {
    // jsdom has no canvas implementation; deterministic fallback also works before fonts load.
    if (measureContext === undefined) {
      measureContext = typeof CanvasRenderingContext2D !== 'undefined'
        ? document.createElement('canvas').getContext('2d') : null;
    }
    const size = (run.size ?? 14) * (run.script && run.script !== 'normal' ? .72 : 1);
    if (!measureContext) return Array.from(text).length * size * .56;
    measureContext.font = `${run.italic ? 'italic' : 'normal'} ${run.bold ? 'bold' : 'normal'} ${size}px ${run.fontFamily || 'Arial'}`;
    return measureContext.measureText(text).width;
  },
};
function CellText({cell, zoom}: {cell: WriterTableResolvedCell; zoom: number}) {
  const layout = layoutWriterCellText({text:cell.text,runs:cell.runs,style:cell.style,
    widthPt:cell.width/zoom,heightPt:cell.height/zoom,metrics:browserMetrics});
  if (!cell.runs?.length && layout.parts.length <= 1 && layout.scale >= .999) return <span style={{whiteSpace:'pre-wrap'}}>{cell.text}</span>;
  // Keep the complete plain text accessible; positioned runs supply the visual display.
  return <span aria-label={cell.text} title={layout.scale < .999 ? 'Text fitted to cell; resize for larger text.' : undefined}
    style={{position:'absolute',inset:0,pointerEvents:'none'}}>
    {layout.parts.map((part,i)=><span key={i} aria-hidden="true" style={{
      position:'absolute',left:part.xPt*zoom,top:part.yPt*zoom,
      fontSize:part.sizePt*zoom,lineHeight:`${part.sizePt*zoom}px`,
      fontFamily:part.run.fontFamily, fontWeight:part.run.bold ? 700 : 400,
      fontStyle:part.run.italic ? 'italic' : 'normal',color:part.run.color,
      textDecoration:[part.run.underline?'underline':'',part.run.strikethrough?'line-through':''].filter(Boolean).join(' ') || 'none',
      whiteSpace:'pre',
    }}>{part.run.text}</span>)}
  </span>;
}

export interface WriterTableBoxContentProps {
  element: WriterElementV2;
  width: number;
  height: number;
  selection?: WriterTableSelection | null;
}

export const WriterTableBoxContent: React.FC<WriterTableBoxContentProps> = ({
  element,
  width,
  height,
  selection,
}) => {
  const draft = useWriterTableCellDraft(state => state.draft?.elementId === element.id ? state.draft : null);
  const model = React.useMemo(() => {
    return buildWriterTableVisualModel({
      element: withWriterTableCellDraft(element, draft),
      width,
      height,
    });
  }, [element, draft, width, height]);

  if (!model) {
    return (
      <div
        className="flex h-full w-full items-center justify-center text-xs text-slate-400"
        data-writer-table-empty="true"
      >
        Invalid table
      </div>
    );
  }

  const zoom = element.rect.width > 0 ? width / element.rect.width : 1;
  const selectedKeys = new Set(
    selection?.elementId === element.id
      ? selection.cells.map((cell) => `${cell.rowIndex}:${cell.columnIndex}`)
      : [],
  );

  const mergedMasterSelectedKeys = new Set<string>();

  if (selection?.elementId === element.id && element.tableData) {
    for (const selected of selection.cells) {
      const selectedCell = element.tableData.rows[selected.rowIndex]?.cells[selected.columnIndex];

      if (selectedCell?.mergedInto) {
        mergedMasterSelectedKeys.add(
          `${selectedCell.mergedInto.rowIndex}:${selectedCell.mergedInto.columnIndex}`,
        );
      }
    }
  }

  return (
    <div
      className="relative h-full w-full overflow-hidden bg-white"
      data-writer-table-box-content="true"
    >
      {model.headerCells.map((cell) => (
        <div
          key={cell.key}
          className="absolute"
          data-writer-table-header-cell="true"
          style={{
            left: cell.x,
            top: cell.y,
            width: cell.width,
            height: cell.height,
            ...writerTableCellStyleToCss(cell.style, zoom),
          }}
        >
          <CellText cell={cell} zoom={zoom}/>
        </div>
      ))}

      {model.bodyCells.map((cell) => {
        const cellKey = `${cell.rowIndex}:${cell.columnIndex}`;
        const selected = selectedKeys.has(cellKey) || mergedMasterSelectedKeys.has(cellKey);

        return (
          <div
            key={cell.key}
            className="absolute"
            data-writer-table-body-cell="true"
            data-writer-table-cell-selected={selected ? 'true' : 'false'}
            style={{
              left: cell.x,
              top: cell.y,
              width: cell.width,
              height: cell.height,
              ...writerTableCellStyleToCss(cell.style, zoom),
              outline: selected ? '2px solid #3B82F6' : undefined,
              outlineOffset: selected ? '-2px' : undefined,
            }}
          >
            <CellText cell={cell} zoom={zoom}/>
          </div>
        );
      })}
    </div>
  );
};
