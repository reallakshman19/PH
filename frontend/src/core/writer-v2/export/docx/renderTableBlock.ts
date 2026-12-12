import {
  BorderStyle,
  HeightRule,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  VerticalAlign,
  WidthType,
  TableLayoutType,
} from 'docx';
import type {
  ITableCellBorders,
  ITableCellOptions,
  TableVerticalAlign,
} from 'docx';
import type {
  PortableExportBlock,
  PortableTableBlock,
  PortableTableBorder,
  PortableTableCellStyle,
} from './types';
import { renderParagraphBlock } from './renderParagraphBlock';
import {sourceRowMinimum} from './sourceRowMinimum';
import { renderPortableBlockChildren } from './renderPortableBlockChildren';
import {
  cssColorToDocxHex,
  ptToDocxBorderSize,
  ptToTwip,
} from './docxUnits';

export function renderTableBlock(block: PortableTableBlock,sourceFlow=false): Table {
  const columnTotalWidth = estimateTableWidth(block);

  return new Table({
    ...(block.columnWidths?{columnWidths:block.columnWidths.map(ptToTwip)}:{}),
    width: block.sourceWidth===undefined?{size:100,type:WidthType.PERCENTAGE}:{size:ptToTwip(block.sourceWidth),type:WidthType.DXA},
    ...(block.sourceWidth!==undefined?{layout:TableLayoutType.FIXED,indent:{size:ptToTwip(block.sourceIndent??0),type:WidthType.DXA}}:{}),
    rows: block.rows.map((row) =>
      new TableRow({
        tableHeader: row.repeatHeader,
        cantSplit: row.cantSplit,
        height: Number.isFinite(row.minHeight) && row.minHeight! > 0 ? { value: ptToTwip(sourceRowMinimum(block,row)!), rule: HeightRule.ATLEAST } : undefined,
        children: row.cells.map((cell) =>
          new TableCell({
            columnSpan: cell.colSpan,
            rowSpan: cell.rowSpan,
            width: cell.width
              ? {
                  size: block.sourceWidth===undefined?widthToPct(cell.width, columnTotalWidth):ptToTwip(cell.width),
                  type: block.sourceWidth===undefined?WidthType.PERCENTAGE:WidthType.DXA,
                }
              : undefined,
            verticalAlign: toDocxVerticalAlign(cell.style?.verticalAlign),
            shading: cell.style?.backgroundColor
              ? {
                  type: ShadingType.CLEAR,
                  fill: cssColorToDocxHex(cell.style.backgroundColor) ?? 'FFFFFF',
                  color: 'auto',
                }
              : undefined,
            margins: toDocxCellMargins(cell.style,block.sourceWidth!==undefined||sourceFlow&&!!cell.style?.sourceInsets),
            borders: toDocxCellBorders(cell.style),
            children: cellChildrenToDocxParagraphs(cell.children,row.keepWithNext,block.sourceWidth!==undefined||sourceFlow&&!!cell.style?.sourceInsets,cell.style?.sourceAlignment,block.sourceWidth!==undefined),
          }),
        ),
      }),
    ),
  });
}

function cellChildrenToDocxParagraphs(
  blocks: PortableExportBlock[],
  keepWithNext?: boolean,
  measuredLayout?:boolean,
  sourceAlignment?:PortableTableCellStyle['sourceAlignment'],
  physicalCell?:boolean,
): (Paragraph | Table)[] {
  if(measuredLayout&&blocks.every(block=>block.type==='paragraph')){
    return blocks.length?blocks.map(block=>renderParagraphBlock({...block,...(sourceAlignment?{alignment:sourceAlignment}:{}),typography:{firstLine:undefined,line:undefined,linePoints:undefined,tabInterval:undefined,tabStops:undefined,left:undefined,right:undefined,...block.typography,before:0,after:0}},keepWithNext,undefined,physicalCell)): [new Paragraph({spacing:{before:0,after:0}})];
  }
  if (keepWithNext && blocks.every(block => block.type === 'paragraph')) {
    return blocks.length ? blocks.map(block => renderParagraphBlock(block, true)) : [new Paragraph({ keepNext: true })];
  }
  const rendered = renderPortableBlockChildren(blocks);
  // A Word cell must end in a paragraph, but can contain nested native tables.
  if (!(rendered.at(-1) instanceof Paragraph)) rendered.push(new Paragraph(''));
  return rendered;
}

function estimateTableWidth(block: PortableTableBlock): number | undefined {
  if(block.columnWidths?.length)return block.columnWidths.reduce((a,b)=>a+b,0);
  const firstRow = block.rows[0];

  if (!firstRow) {
    return undefined;
  }

  const total = firstRow.cells.reduce((sum, cell) => {
    return sum + (cell.width ?? 0);
  }, 0);

  return total > 0 ? total : undefined;
}

function widthToPct(
  width: number,
  totalWidth: number | undefined,
): number {
  if (!totalWidth || totalWidth <= 0) {
    return Math.max(1, Math.min(100, Math.round(width)));
  }

  return Math.max(1, Math.min(100, Math.round((width / totalWidth) * 100)));
}

function toDocxVerticalAlign(
  value: PortableTableCellStyle['verticalAlign'],
): TableVerticalAlign | undefined {
  if (value === 'middle') return VerticalAlign.CENTER;
  if (value === 'bottom') return VerticalAlign.BOTTOM;
  if (value === 'top') return VerticalAlign.TOP;
  return undefined;
}

function toDocxCellMargins(
  style: PortableTableCellStyle | undefined,
  measuredLayout:boolean,
): ITableCellOptions['margins'] | undefined {
  const padding = style?.padding;
  if(measuredLayout&&style?.sourceInsets){
    const value=(side:'top'|'bottom'|'left'|'right')=>{const v=style.sourceInsets?.[side];return Number.isFinite(v)&&v!>=0?ptToTwip(v!):ptToTwip(padding??6);};
    return {top:value('top'),bottom:value('bottom'),left:value('left'),right:value('right')};
  }

  if (padding === undefined) {
    return {
      top: 120,
      bottom: 120,
      left: 120,
      right: 120,
    };
  }

  const value = ptToTwip(padding);

  return {
    top: value,
    bottom: value,
    left: value,
    right: value,
  };
}

function toDocxCellBorders(
  style: PortableTableCellStyle | undefined,
): ITableCellBorders | undefined {
  const borders = style?.borders;

  if (!borders) {
    return {
      top: defaultBorder(),
      right: defaultBorder(),
      bottom: defaultBorder(),
      left: defaultBorder(),
    };
  }

  return {
    top: toDocxBorder(borders.top),
    right: toDocxBorder(borders.right),
    bottom: toDocxBorder(borders.bottom),
    left: toDocxBorder(borders.left),
  };
}

function defaultBorder() {
  return {
    style: BorderStyle.SINGLE,
    size: 1,
    color: 'CBD5E1',
  };
}

function toDocxBorder(border: PortableTableBorder | undefined) {
  if (!border || border.style === 'none' || border.width === 0) {
    return {
      style: BorderStyle.NONE,
      size: 0,
      color: 'FFFFFF',
    };
  }

  return {
    style: toDocxBorderStyle(border.style),
    size: ptToDocxBorderSize(border.width ?? 0.5),
    color: cssColorToDocxHex(border.color) ?? 'CBD5E1',
  };
}

function toDocxBorderStyle(
  style: PortableTableBorder['style'],
): (typeof BorderStyle)[keyof typeof BorderStyle] {
  if (style === 'dashed') return BorderStyle.DASHED;
  if (style === 'dotted') return BorderStyle.DOTTED;
  if (style === 'double') return BorderStyle.DOUBLE;
  return BorderStyle.SINGLE;
}
