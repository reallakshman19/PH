import {
  AlignmentType,
  ImageRun,
  HorizontalPositionRelativeFrom,
  VerticalPositionRelativeFrom,
  TextWrappingType,
  Tab,TabStopType,
  LineRuleType,
  Paragraph,
  TextRun,
} from 'docx';
import type { PortableImageBlock, WriterDocxExportDiagnostic } from './types';
import type {SourceFlowImagePair} from './sourceFlowImagePair';
import { layoutDocxFigure, FIGURE_CAPTION_FONT_PT, FIGURE_CAPTION_LINE_PT } from './docxFigureLayout';
import { ptToTwip } from './docxUnits';
import { renderInlineTextRuns } from './renderTextRuns';
import type { WriterPageSetupV2 } from '../../types';
import { sniffWriterImageFormat, probeWriterImageDimensions } from '@/core/admission/image/writerImageAdmission';
import type { WriterDocxAssetResolver } from './writerDocxAssetResolver';
import { dataUrlToBytes } from './writerDocxAssetResolver';

export async function renderImageBlock(
  block: PortableImageBlock,
  assets: WriterDocxAssetResolver,
  diagnostics: WriterDocxExportDiagnostic[],
  pageSetup?: WriterPageSetupV2,
  capture?: (run:ImageRun,widthPt:number)=>void,
): Promise<Paragraph[]> {
  const caption = block.caption?.replace(/\r\n?/g, '\n').trim() ?? '';
  const resolved = await resolveImageBytes(block, assets, diagnostics);

  if (!resolved) {
    diagnostics.push({
      level: 'warning',
      code: 'MISSING_IMAGE_ASSET',
      message: 'Image block could not be resolved for DOCX export.',
      elementId: block.elementId,
      elementType: block.elementType,
      pageIndex: block.pageIndex,
    });

    return figurePlaceholder('[Missing image]', caption);
  }

  const imageType = mimeTypeToDocxImageType(resolved.mimeType);

  if (!imageType) {
    diagnostics.push({
      level: 'warning',
      code: 'UNSUPPORTED_DOCX_FEATURE',
      message: `Unsupported image MIME type for DOCX export: ${resolved.mimeType}`,
      elementId: block.elementId,
      elementType: block.elementType,
      pageIndex: block.pageIndex,
    });

    return figurePlaceholder('[Unsupported image]', caption);
  }

  let size: ReturnType<typeof layoutDocxFigure>;
  try {
    const intrinsic = readDocxImageDimensions(resolved.bytes, imageType);
    if (!intrinsic) throw new Error('The image dimensions cannot be read from the file. Replace the image and retry DOCX export.');
    size = layoutDocxFigure({ pageSetup, intrinsic, caption, requestedWidth: block.width, requestedHeight: block.height });
  } catch (error) {
    diagnostics.push({
      level: 'error', code: 'FIGURE_LAYOUT_UNSAFE', elementId: block.elementId,
      elementType: block.elementType, pageIndex: block.pageIndex,
      message: error instanceof Error ? error.message : 'The figure cannot fit in the DOCX.',
    });
    return figurePlaceholder('[Figure needs layout adjustment]', caption);
  }

  const anchor=block.sourceAnchor;
  const imageRun = new ImageRun({
        type: imageType,
        data: resolved.bytes,
        transformation: {width:size.width,height:size.height},
        ...(anchor?{floating:{horizontalPosition:{relative:HorizontalPositionRelativeFrom.PAGE,offset:Math.round(anchor.x*12700)},verticalPosition:{relative:VerticalPositionRelativeFrom.PAGE,offset:Math.round(anchor.y*12700)},wrap:{type:TextWrappingType.NONE},allowOverlap:true,layoutInCell:false}}:{}),
        altText:{title:block.altText??'Writer image',description:block.altText??'',name:block.altText??'Writer image'},
  });
  capture?.(imageRun,size.width*72/96);
  const keepCaption=!!caption||block.keepWithSourceCaption===true;
  const imageParagraph = new Paragraph({
    ...(block.sourceIndent!==undefined?{alignment:AlignmentType.LEFT,indent:{left:ptToTwip(block.sourceIndent)},...(caption?{keepNext:true}:{})}:caption?{alignment:AlignmentType.CENTER,keepNext:true}:{}),
    ...(keepCaption?{keepNext:true}:{}),
    keepLines: true,
    spacing: anchor?{before:0,after:0,line:20,lineRule:LineRuleType.EXACT}:{
      before: block.sourceBefore===undefined?120:ptToTwip(block.sourceBefore),
      after: keepCaption ? 40 : 120,
    },
    children: [imageRun,
    ],
  });

  return caption ? [imageParagraph, renderCaption(caption)] : [imageParagraph];
}

function renderCaption(caption: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    keepLines: true,
    spacing: { before: 0, after: 120, line: ptToTwip(FIGURE_CAPTION_LINE_PT), lineRule: LineRuleType.EXACT },
    children: renderInlineTextRuns([{ text: caption, style: { fontFamily: 'Arial', fontSize: FIGURE_CAPTION_FONT_PT, italic: true, color: '64748B' } }]),
  });
}

function figurePlaceholder(message: string, caption: string): Paragraph[] {
  const placeholder = new Paragraph({ keepNext: Boolean(caption), children: [new TextRun(message)] });
  return caption ? [placeholder, renderCaption(caption)] : [placeholder];
}

function readDocxImageDimensions(bytes: Uint8Array, type: 'png' | 'jpg' | 'gif' | 'bmp') {
  if (type === 'png' || type === 'jpg') {
    const format = sniffWriterImageFormat(bytes);
    return format && format === (type === 'jpg' ? 'jpeg' : 'png') ? probeWriterImageDimensions(bytes, format) : null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === 'gif' && bytes.length >= 10 && /^GIF8[79]a$/.test(String.fromCharCode(...bytes.subarray(0, 6)))) {
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (type === 'bmp' && bytes.length >= 26 && bytes[0] === 66 && bytes[1] === 77) {
    const dib = view.getUint32(14, true);
    if (dib === 12) return { width: view.getUint16(18, true), height: view.getUint16(20, true) };
    if (dib >= 40) return { width: view.getInt32(18, true), height: Math.abs(view.getInt32(22, true)) };
  }
  return null;
}

async function resolveImageBytes(
  block: PortableImageBlock,
  assets: WriterDocxAssetResolver,
  diagnostics: WriterDocxExportDiagnostic[],
): Promise<{
  bytes: Uint8Array;
  mimeType: string;
} | null> {
  if (block.assetId) {
    const asset = await assets.getImageAsset(block.assetId);

    if (asset) {
      return {
        bytes: asset.bytes,
        mimeType: asset.mimeType,
      };
    }
  }

  if (block.src?.startsWith('data:image/')) {
    diagnostics.push({
      level: 'info',
      code: 'INLINE_IMAGE_SRC_USED',
      message: 'Inline image data URL was used for DOCX export.',
      elementId: block.elementId,
      elementType: block.elementType,
      pageIndex: block.pageIndex,
    });

    return {
      bytes: dataUrlToBytes(block.src),
      mimeType: block.src.slice(5, block.src.indexOf(';')),
    };
  }

  return null;
}

function mimeTypeToDocxImageType(
  mimeType: string,
): 'png' | 'jpg' | 'gif' | 'bmp' | undefined {
  const normalized = mimeType.toLowerCase();

  if (normalized.includes('png')) return 'png';
  if (normalized.includes('jpeg') || normalized.includes('jpg')) return 'jpg';
  if (normalized.includes('gif')) return 'gif';
  if (normalized.includes('bmp')) return 'bmp';

  return undefined;
}

/** Pair only successful normal inline image runs. If either asset fails or
 * intrinsic fitting invalidates the measured lane, retain the two normal
 * paragraphs including their existing advisory placeholder. */
export async function renderSourceFlowImagePair(pair:SourceFlowImagePair,assets:WriterDocxAssetResolver,diagnostics:WriterDocxExportDiagnostic[],setup?:WriterPageSetupV2){
 const runs:{run:ImageRun;widthPt:number}[]=[];
 const capture=(run:ImageRun,widthPt:number)=>runs.push({run,widthPt});
 const left=await renderImageBlock(pair.left,assets,diagnostics,setup,capture);
 const right=await renderImageBlock(pair.right,assets,diagnostics,setup,capture);
 if(runs.length!==2||runs[0].widthPt>pair.tabPt||pair.tabPt+runs[1].widthPt>pair.bodyWidth)return [...left,...right];
 return [new Paragraph({alignment:AlignmentType.LEFT,keepLines:true,spacing:{before:120,after:120},
  tabStops:[{type:TabStopType.LEFT,position:ptToTwip(pair.tabPt)}],
  children:[runs[0].run,new TextRun({children:[new Tab()]}),runs[1].run]})];
}
