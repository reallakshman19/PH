import { throwIfAborted } from '../../../cancellation/operationCancellation';
import { writerFooterAppearance, WRITER_FOOTER_BOTTOM, WRITER_FOOTER_MIN_BOTTOM_MARGIN, WRITER_FOOTER_SEPARATOR } from '../../writerRunningFooter';
import {
  AlignmentType,
  Column,
  ColumnBreak,
  SectionType,
  BorderStyle,
  Header,
  Footer,
  PageNumber,
  Tab,
  TabStopType,
  TextRun,
  Document,
  LevelFormat,
  LineRuleType,
  Packer,
  Paragraph,
  Table,
} from 'docx';
import { normalizeWriterRunningHeader, writerHeaderAppearance, WRITER_HEADER_TOP, WRITER_HEADER_FONT_SIZE, WRITER_HEADER_RULE_COLOR } from '../../writerRunningHeader';
import type { PdfRect,WriterPageSetupV2 } from '../../types';
import {sourceFlowImagePair} from './sourceFlowImagePair';
import {renderSourceFlowImagePair} from './renderImageBlock';
import type { PortableExportBlock, WriterDocxExportDiagnostic } from './types';
import {
  DEFAULT_DOCX_FONT_FAMILY,
  DEFAULT_DOCX_FONT_SIZE_PT,
  inchToTwip,
  ptToHalfPoints,
  ptToTwip,
} from './docxUnits';
import { renderHeadingBlock } from './renderHeadingBlock';
import { renderImageBlock } from './renderImageBlock';
import { renderListBlock } from './renderListBlock';
import { renderPageBreakBlock } from './renderPageBreakBlock';
import { renderParagraphBlock } from './renderParagraphBlock';
import { renderTableBlock } from './renderTableBlock';
import type { WriterDocxAssetResolver } from './writerDocxAssetResolver';

export interface BuildWriterDocxDocumentInput {
  blocks: PortableExportBlock[];
  assets: WriterDocxAssetResolver;
  title?: string;
  pageSetup?: WriterPageSetupV2;
  sourcePageSetups?: readonly (WriterPageSetupV2 | undefined)[];
  sourceFlowBoundaries?:boolean;
  sourceFlowImageRects?:ReadonlyMap<string,PdfRect>;
  signal?: AbortSignal;
}

export interface BuildWriterDocxDocumentResult {
  bytes: Uint8Array;
  diagnostics: WriterDocxExportDiagnostic[];
}

type DocxDocumentChild = Paragraph | Table;

export async function buildWriterDocxDocument(
  input: BuildWriterDocxDocumentInput,
): Promise<BuildWriterDocxDocumentResult> {
  const diagnostics: WriterDocxExportDiagnostic[] = [];
  let children: DocxDocumentChild[] = [];
  const setupAt=(index:number)=>{
    const source=input.sourcePageSetups?.[index];
    return source?{...input.pageSetup,...source}:input.pageSetup;
  };
  const initialSetup=(s:WriterPageSetupV2|undefined)=>s?.sourceDocxColumns?.bandTop!==undefined?{...s,sourceDocxColumns:undefined}:s;
  let fullSetup=setupAt(0),setup=initialSetup(fullSetup),continuous=false;
  const sections:{children:DocxDocumentChild[];setup:WriterPageSetupV2|undefined;continuous:boolean}[]=[];
  const clearance=(points:number)=>new Paragraph({spacing:{before:0,after:0,line:Math.max(1,ptToTwip(points)),lineRule:LineRuleType.EXACT},keepNext:true});
  const flush=()=>{if(!children.length)children.push(new Paragraph(''));sections.push({children,setup,continuous});children=[];};
  throwIfAborted(input.signal,'build Word sections');
  let nextTextPageBreak=false,consumedImageIndex=-1,activeColumn=0;
  for (const [blockIndex,block] of input.blocks.entries()) {
    if(blockIndex===consumedImageIndex)continue;
    throwIfAborted(input.signal,'build Word content');
    if(fullSetup?.sourceDocxColumns?.bandTop!==undefined&&!setup?.sourceDocxColumns&&block.sourceColumn!==undefined){
      flush();setup=fullSetup;continuous=true;activeColumn=0;
    }
    if(setup?.sourceDocxColumns&&block.sourceColumn===1&&activeColumn===0){
      children.push(new Paragraph({children:[new ColumnBreak()],spacing:{before:0,after:0,line:1,lineRule:LineRuleType.EXACT}}));activeColumn=1;
    }
    if (block.type === 'paragraph'||block.type==='heading') {
      // Word can suppress paragraph spacing at the beginning of a page.
      // Explicit measured clearance retains the physical source top gap.
      const gap=block.sourceLeadingClearance;
      const measured=!!input.sourcePageSetups&&!!block.typography&&Number.isFinite(gap)&&gap!>0;
      if(measured)children.push(clearance(gap!));
      const content=measured&&block.typography?{...block,typography:{...block.typography,before:0}}:block;
      children.push(content.type==='paragraph'?renderParagraphBlock(content,undefined,nextTextPageBreak):renderHeadingBlock(content,nextTextPageBreak));
      nextTextPageBreak=false;
      continue;
    }

    if (block.type === 'list') {
      children.push(...renderListBlock(block));
      continue;
    }

    if (block.type === 'table') {
      // Word flow tables have no native spacing-before property. Retain
      // measured clearance as an empty line, not an extra data row.
      if(block.sourceWidth!==undefined&&Number.isFinite(block.sourceBefore)&&block.sourceBefore!>0){
        children.push(clearance(block.sourceBefore!));
      }
      children.push(renderTableBlock(block,input.sourceFlowBoundaries===true&&!input.sourcePageSetups));
      continue;
    }

    if (block.type === 'image') {
      const pair=sourceFlowImagePair(block,input.blocks[blockIndex+1],input.sourceFlowImageRects,setup);
      if(pair){children.push(...await renderSourceFlowImagePair(pair,input.assets,diagnostics,setup));consumedImageIndex=blockIndex+1;continue;}
      children.push(
        ...(await renderImageBlock(block, input.assets, diagnostics, setup)),
      );
      continue;
    }

    if (block.type === 'pageBreak') {
      // Yield at physical page boundaries to allow UI cancellation.
      if(input.signal){await new Promise<void>(resolve=>setTimeout(resolve,0));throwIfAborted(input.signal,'build Word pages');}
      const next=setupAt(block.toPageIndex);
      if(input.sourcePageSetups&&block.fromPageIndex!==block.toPageIndex&&(!!fullSetup?.sourceDocxColumns||!!next?.sourceDocxColumns||sectionLayoutKey(next)!==sectionLayoutKey(fullSetup))){
        flush();fullSetup=next;setup=initialSetup(next);continuous=false;activeColumn=0;
      }else if(input.sourceFlowBoundaries&&!input.sourcePageSetups&&block.fromPageIndex!==block.toPageIndex&&
        (input.blocks[blockIndex+1]?.type==='paragraph'||input.blocks[blockIndex+1]?.type==='heading')&&
        input.blocks[blockIndex-1]?.type!=='pageBreak'&&children.length){
        nextTextPageBreak=true;
      }else children.push(renderPageBreakBlock());
    }
  }
  flush();

  const document = new Document({
    ...(sections.some(s=>writerFooterAppearance(s.setup).pageNumbers) ? { features: { updateFields: true } } : {}),
    creator: 'DocPlane Writer V2',
    title: input.title ?? 'Writer V2 DOCX Export',
    styles: {
      default: {
        document: {
          run: {
            font: DEFAULT_DOCX_FONT_FAMILY,
            size: ptToHalfPoints(DEFAULT_DOCX_FONT_SIZE_PT),
          },
          paragraph: {
            spacing: {
              after: 120,
            },
          },
        },
      },
      paragraphStyles: [
        {
          id: 'Heading1',
          name: 'Heading 1',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: {
            bold: true,
            size: ptToHalfPoints(20),
            font: DEFAULT_DOCX_FONT_FAMILY,
          },
          paragraph: {
            spacing: {
              before: 240,
              after: 120,
            },
          },
        },
        {
          id: 'Heading2',
          name: 'Heading 2',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: {
            bold: true,
            size: ptToHalfPoints(16),
            font: DEFAULT_DOCX_FONT_FAMILY,
          },
          paragraph: {
            spacing: {
              before: 200,
              after: 100,
            },
          },
        },
        {
          id: 'Heading3',
          name: 'Heading 3',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: {
            bold: true,
            size: ptToHalfPoints(14),
            font: DEFAULT_DOCX_FONT_FAMILY,
          },
          paragraph: {
            spacing: {
              before: 160,
              after: 80,
            },
          },
        },
      ],
    },
    numbering: {
      config: [
        {
          reference: 'writer-v2-numbering',
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: LevelFormat.DECIMAL,
            text: `%${level + 1}.`,
            alignment: AlignmentType.LEFT,
            style: {
              paragraph: {
                indent: {
                  left: 720 + level * 360,
                  hanging: 360,
                },
              },
            },
          })),
        },
      ],
    },
    sections: sections.map(({children,setup,continuous},sectionIndex)=>{
      const headerAppearance=writerHeaderAppearance(setup);
      const runningHeader=normalizeWriterRunningHeader(setup?.runningHeader);
      const sourceHeader=setup?.sourceDocxHeader;
      const footer=writerFooterAppearance(setup);
      const measured=setup?.sourceDocxFooter;
      const separate=!!(measured&&footer.text&&footer.pageNumbers&&measured.textLeft!==undefined&&measured.numberRight!==undefined&&measured.numberRight>measured.textLeft);
      const footerIndent=measured?.textLeft!==undefined&&setup?measured.textLeft-setup.marginLeft:undefined;
      const footerRight=measured?.numberRight!==undefined&&!footer.text&&setup?setup.width-setup.marginRight-measured.numberRight:undefined;
      return {
        properties: {
          page: createDocxPageProperties(setup),
          ...(continuous?{type:SectionType.CONTINUOUS}:{}),
          ...(setup?.sourceDocxColumns?{column:setup.sourceDocxColumns.rightWidth!==undefined?{count:2,equalWidth:false,children:[new Column({width:ptToTwip(setup.sourceDocxColumns.width),space:ptToTwip(setup.sourceDocxColumns.gap)}),new Column({width:ptToTwip(setup.sourceDocxColumns.rightWidth),space:0})]}:{count:2,equalWidth:true,space:ptToTwip(setup.sourceDocxColumns.gap)}}:{}),
        },
        ...(runningHeader ? {
          headers: { default: new Header({ children: [new Paragraph({
            spacing: { before: 0, after: 0 },
            alignment: sourceHeader?AlignmentType.LEFT:headerAppearance.alignment,
            ...(sourceHeader&&setup?{indent:{left:Math.round((sourceHeader.left-setup.marginLeft)*20)}}:{}),
            ...(headerAppearance.rule ? {
              border: { bottom: { style: BorderStyle.SINGLE, size: 6, space: 3, color: headerAppearance.ruleColor.slice(1) } },
            } : {}),
            children: [new TextRun({
              text: runningHeader, font: sourceHeader?.fontFamily??'Arial', size: ptToHalfPoints(sourceHeader?.fontSize??WRITER_HEADER_FONT_SIZE),
              ...(sourceHeader?.bold!==undefined?{bold:sourceHeader.bold}:{}),...(sourceHeader?.italic!==undefined?{italics:sourceHeader.italic}:{}),
              color: WRITER_HEADER_RULE_COLOR.slice(1),
            })],
          })] }) },
        } : sectionIndex>0&&sections.slice(0,sectionIndex).some(s=>normalizeWriterRunningHeader(s.setup?.runningHeader))?{headers:{default:new Header({children:[new Paragraph('')]})}}:{}),
        ...(footer.text || footer.pageNumbers ? {
          footers: { default: new Footer({ children: [new Paragraph({
            // Calculated PAGE/NUMPAGES field results can inherit paragraph
            // typography rather than the field's containing text run.
            ...(measured?.fontFamily&&Number.isFinite(measured.fontSize)&&measured.fontSize!>0
              ? {run:{font:measured.fontFamily,size:ptToHalfPoints(measured.fontSize!),bold:measured.bold,italics:measured.italic}} : {}),
            spacing: { before: 0, after: 0 },
            alignment: separate?AlignmentType.LEFT:footerRight!==undefined?AlignmentType.RIGHT:footer.alignment,
            ...(footerIndent!==undefined||footerRight!==undefined?{indent:{...(footerIndent!==undefined?{left:Math.round(footerIndent*20)}:{}),...(footerRight!==undefined?{right:Math.round(footerRight*20)}:{})}}:{}),
            ...(separate&&setup?{tabStops:[{type:TabStopType.RIGHT,position:ptToTwip(measured!.numberRight!-setup.marginLeft)}]}:{}),
            children: [new TextRun({
              children: [
                ...(footer.text ? [footer.text] : []),
                ...(footer.text && footer.pageNumbers ? [separate?new Tab():WRITER_FOOTER_SEPARATOR] : []),
                ...(footer.pageNumbers ? measured?.numberFormat==='slash'?[PageNumber.CURRENT,' / ',PageNumber.TOTAL_PAGES]:['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES] : []),
              ],
              font: measured?.fontFamily??'Arial', size: ptToHalfPoints(Number.isFinite(measured?.fontSize)&&measured!.fontSize!>0?measured!.fontSize!:WRITER_HEADER_FONT_SIZE),bold:measured?.bold,italics:measured?.italic, color: WRITER_HEADER_RULE_COLOR.slice(1),
            })],
          })] }) },
        } : sectionIndex>0&&sections.slice(0,sectionIndex).some(s=>{const f=writerFooterAppearance(s.setup);return f.text||f.pageNumbers;})?{footers:{default:new Footer({children:[new Paragraph('')]})}}:{}),
        children,
      };}),
  });

  throwIfAborted(input.signal,'pack Word document');
  const bytes = new Uint8Array(await Packer.toArrayBuffer(document));
  throwIfAborted(input.signal,'publish Word document');

  return {
    bytes,
    diagnostics,
  };
}

/** Word inherits header/footer from preceding sections unless explicitly
 * replaced. The layout key includes all represented section-level semantics. */
function sectionLayoutKey(setup:WriterPageSetupV2|undefined){
  return JSON.stringify([createDocxPageProperties(setup),normalizeWriterRunningHeader(setup?.runningHeader),writerHeaderAppearance(setup),writerFooterAppearance(setup),setup?.sourceDocxFooter,setup?.sourceDocxHeader]);
}
function createDocxPageProperties(pageSetup: WriterPageSetupV2 | undefined) {
  if (!pageSetup) {
    return {
      margin: {
        top: inchToTwip(1),
        right: inchToTwip(1),
        bottom: inchToTwip(1),
        left: inchToTwip(1),
      },
    };
  }

  const footer = writerFooterAppearance(pageSetup);
  return {
    size: {
      width: ptToTwip(pageSetup.width),
      height: ptToTwip(pageSetup.height),
    },
    margin: {
      top: ptToTwip(pageSetup.marginTop),
      right: ptToTwip(pageSetup.marginRight),
      bottom: ptToTwip(Math.max(pageSetup.marginBottom, footer.text || footer.pageNumbers ? WRITER_FOOTER_MIN_BOTTOM_MARGIN : 0)),
      left: ptToTwip(pageSetup.marginLeft),
      ...(pageSetup.runningHeader ? { header: ptToTwip(pageSetup.sourceDocxHeader?.top??WRITER_HEADER_TOP) } : {}),
      ...(footer.text || footer.pageNumbers ? { footer: ptToTwip(pageSetup.sourceDocxFooter?Math.max(0,pageSetup.height-pageSetup.sourceDocxFooter.bottom):WRITER_FOOTER_BOTTOM) } : {}),
    },
  };
}
