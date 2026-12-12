import {describe,it,expect} from 'vitest';
import {applySourceBlockLayout,estimateSourceTableOverflow,type SourceBlockRect} from './sourceBlockLayout';
import {fitSourceParagraphAdvances,sourceSpaceAdvance,fitSourceVerticalInsets,sourceCellTextWidth} from './sourceTableLineBoxes';
import {WRITER_PAGE_PRESETS} from '../../types';
import type {PortableExportBlock,PortableParagraphBlock,PortableImageBlock,PortableTableBlock} from './types';
import {buildWriterDocxDocument} from './buildWriterDocxDocument';
import {createWriterDocxAssetResolver} from './writerDocxAssetResolver';
import JSZip from 'jszip';
const setup=WRITER_PAGE_PRESETS.Letter;
const para=(id:string):PortableParagraphBlock=>({type:'paragraph',elementId:id,pageIndex:0,children:[{text:'Measured source line',style:{fontSize:10,fontFamily:'Arial'}}]});
const image=(id:string):PortableImageBlock=>({type:'image',elementId:id,pageIndex:0,width:40,height:25,src:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kv1sAAAAASUVORK5CYII='});
const map=(pairs:[string,SourceBlockRect][])=>new Map(pairs);
describe('source line and leading image layout reconciliation',()=>{
 it('CF: source-disjoint lateral image anchors without consuming the adjacent lane',()=>{
  const result=applySourceBlockLayout([para('a'),image('side'),para('b')],map([['a',{x:100,y:100,width:120,height:10}],['side',{x:350,y:95,width:40,height:25}],['b',{x:100,y:150,width:120,height:10}]]),[setup]);
  expect((result[1] as PortableImageBlock).sourceAnchor).toEqual({x:350,y:95});
  expect((result[2] as PortableParagraphBlock).typography?.before).toBe(40);
 });
 it('CF: revisiting a prior physical band never consumes its vertical gap twice',()=>{
  const result=applySourceBlockLayout([para('a'),para('b'),para('c'),para('d')],map([['a',{x:100,y:100,width:120,height:10}],['b',{x:100,y:300,width:120,height:10}],['c',{x:350,y:150,width:120,height:10}],['d',{x:350,y:400,width:120,height:10}]]),[setup]);
  expect((result[2] as PortableParagraphBlock).typography?.before).toBe(0);
  expect((result[3] as PortableParagraphBlock).typography?.before).toBe(90);
 });
 it('GF: isolated mid-page image anchors without consuming its blank band twice',()=>{
  const result=applySourceBlockLayout([para('a'),image('mid'),para('b')],map([['a',{x:100,y:100,width:200,height:10}],['mid',{x:130,y:140,width:40,height:25}],['b',{x:100,y:220,width:200,height:10}]]),[setup]);
  expect((result[1] as PortableImageBlock).sourceAnchor).toEqual({x:130,y:140});
  expect((result[2] as PortableParagraphBlock).typography?.before).toBe(110);
 });
 it('CF1: independently positioned leading images are page anchored, not stacked as body text',async()=>{
  const input:PortableExportBlock[]=[image('a'),image('b'),para('p')];
  const measured=map([['a',{x:80,y:80,width:40,height:25}],['b',{x:450,y:75,width:40,height:25}],['p',{x:80,y:150,width:200,height:10,lineCount:1,lineInkHeight:10}]]);
  const output=applySourceBlockLayout(input,measured,[setup]);
  expect(output[0]).toMatchObject({sourceAnchor:{x:80,y:80}});expect(output[1]).toMatchObject({sourceAnchor:{x:450,y:75}});
  expect(output[2]).toMatchObject({typography:{before:150-setup.marginTop}});
  const doc=await buildWriterDocxDocument({blocks:output,assets:createWriterDocxAssetResolver([]),sourcePageSetups:[setup]});
  const xml=await(await JSZip.loadAsync(doc.bytes)).file('word/document.xml')!.async('string');
  expect(xml.match(/<wp:anchor /g)).toHaveLength(2);expect(xml).toContain('<wp:posOffset>1016000</wp:posOffset>');expect(xml).toContain('<wp:posOffset>5715000</wp:posOffset>');
 });
 it('CF2: measured line reserve uses only available blank margin, never changes font size',()=>{
  const input=para('p');const out=applySourceBlockLayout([input],map([['p',{x:100,y:150,width:440,height:40,linePitch:15,lineCount:3,lineInkHeight:10}]]),[setup])[0] as PortableParagraphBlock;
  expect(out.sourceRightIndent).toBeLessThan(0);expect(out.sourceRightIndent).toBeGreaterThanOrEqual(-10);expect(out.typography?.right).toBe(0);
  expect(out.children).toEqual(input.children);expect(out.typography?.linePoints).toBe(15);
 });
 it('CF3: measured line leading is not added a second time to the next physical gap',()=>{
  const output=applySourceBlockLayout([para('a'),para('b')],map([['a',{x:100,y:100,width:200,height:40,linePitch:15,lineCount:3,lineInkHeight:10}],['b',{x:100,y:160,width:200,height:10,lineCount:1,lineInkHeight:10}]]),[setup]);
  expect((output[1] as PortableParagraphBlock).typography?.before).toBe(15);
 });
 it('GF1: adjacent column keeps its physical lane boundary',()=>{
  const output=applySourceBlockLayout([para('p')],map([['p',{x:100,y:100,width:180,height:40,lineCount:3,lineInkHeight:10,laneRight:300}]]),[setup])[0] as PortableParagraphBlock;
  expect(output.typography?.right).toBe(setup.width-setup.marginRight-300);
 });
 it('CF4: measured source pitch is an expanding Word minimum, explicit Writer exact spacing is unchanged',async()=>{
  const ordinary={...para('ordinary'),typography:{linePoints:10}} as PortableParagraphBlock;
  const output=applySourceBlockLayout([para('measured')],map([['measured',{x:100,y:100,width:200,height:36,linePitch:12,lineCount:3,lineInkHeight:10}]]),[setup]);
  expect(output[0]).toMatchObject({sourceLineMinimum:true,typography:{linePoints:12}});
  const doc=await buildWriterDocxDocument({blocks:[...output,ordinary],assets:createWriterDocxAssetResolver([]),sourcePageSetups:[setup]});
  const xml=await(await JSZip.loadAsync(doc.bytes)).file('word/document.xml')!.async('string');
  expect(xml).toMatch(/w:line="240"[^>]*w:lineRule="atLeast"|w:lineRule="atLeast"[^>]*w:line="240"/);
  expect(xml).toMatch(/w:line="200"[^>]*w:lineRule="exact"|w:lineRule="exact"[^>]*w:line="200"/);
 });
 it('CF: measured clearance before a table is serialized once, without inserting a table row',async()=>{
  const table:PortableTableBlock={type:'table',elementId:'table',pageIndex:0,columnWidths:[100],rows:[{minHeight:20,cells:[{width:100,children:[para('cell')]}]}]};
  const out=applySourceBlockLayout([para('before'),table,para('after')],map([['before',{x:100,y:100,width:100,height:10}],['table',{x:100,y:150,width:100,height:20}],['after',{x:100,y:190,width:100,height:10}]]),[setup]);
  expect(out[1]).toMatchObject({sourceBefore:40,sourceWidth:100});expect(out[2]).toMatchObject({typography:{before:20}});
  const doc=await buildWriterDocxDocument({blocks:out,assets:createWriterDocxAssetResolver([]),sourcePageSetups:[setup]});
  const xml=await(await JSZip.loadAsync(doc.bytes)).file('word/document.xml')!.async('string');
  expect(xml).toMatch(/w:line="800"[^>]*w:lineRule="exact"|w:lineRule="exact"[^>]*w:line="800"/);expect(xml.match(/<w:tr(?:\s|>)/g)).toHaveLength(1);
  expect(table.sourceBefore).toBeUndefined();
 });
 it('GF2: overlapping or captioned images remain editable inline content',()=>{
  const output=applySourceBlockLayout([image('a'),{...image('b'),caption:'Measured caption'},para('p')],map([['a',{x:80,y:130,width:40,height:25}],['b',{x:450,y:75,width:40,height:25}],['p',{x:80,y:150,width:200,height:10}]]),[setup]);
  expect((output[0] as PortableImageBlock).sourceAnchor).toBeUndefined();expect((output[1] as PortableImageBlock).sourceAnchor).toBeUndefined();
 });
});

it('CF: source layout serializes independent measured insets while auto-flow retains ordinary padding',async()=>{
 const table:PortableTableBlock={type:'table',elementId:'table',pageIndex:0,columnWidths:[100],rows:[{minHeight:40,cells:[{width:100,style:{padding:2,sourceInsets:{top:8,bottom:0,left:5,right:0}},children:[para('cell')]}]}]};
 const fixed=applySourceBlockLayout([table],map([['table',{x:100,y:100,width:100,height:40}]]),[setup]);
 const render=async(blocks:PortableExportBlock[])=>{const result=await buildWriterDocxDocument({blocks,assets:createWriterDocxAssetResolver([]),sourcePageSetups:[setup]});return(await JSZip.loadAsync(result.bytes)).file('word/document.xml')!.async('string');};
 const fixedXml=await render(fixed),autoXml=await render([table]);
 expect(fixedXml).toMatch(/<w:top [^>]*w:w="160"/);expect(fixedXml).toMatch(/<w:left [^>]*w:w="100"/);
 expect(autoXml).toMatch(/<w:top [^>]*w:w="40"/);expect(autoXml).not.toMatch(/<w:top [^>]*w:w="160"/);
 expect(fixedXml).toContain('Measured source line');expect(table.rows[0].cells[0].style?.padding).toBe(2);
});

it('CF: continuation page clearance is a real line, not suppressible paragraph-before spacing',async()=>{
 const next={...para('next'),pageIndex:1};
 const blocks:PortableExportBlock[]=[para('first'),{type:'pageBreak',fromPageIndex:0,toPageIndex:1},next];
 const fixed=applySourceBlockLayout(blocks,map([['first',{x:100,y:100,width:100,height:10}],['next',{x:100,y:114,width:100,height:10}]]),[setup,setup]);
 expect(fixed[0]).not.toHaveProperty('sourceLeadingClearance');expect(fixed[2]).toMatchObject({sourceLeadingClearance:114-setup.marginTop});
 const doc=await buildWriterDocxDocument({blocks:fixed,assets:createWriterDocxAssetResolver([]),sourcePageSetups:[setup,setup]});
 const xml=await(await JSZip.loadAsync(doc.bytes)).file('word/document.xml')!.async('string');
 const tail=xml.slice(xml.indexOf('w:type="page"'));const gap=(114-setup.marginTop)*20;
 expect(tail).toContain('w:line="'+gap+'"');expect(tail).toContain('w:lineRule="exact"');expect(tail).toContain('w:before="0"');
 expect((next as PortableParagraphBlock).typography).toBeUndefined();
});
it('GF: an ordinary paragraph after a Writer page break retains its existing spacing',async()=>{
 const ordinary={...para('ordinary'),pageIndex:1,typography:{before:42}} as PortableParagraphBlock;
 const doc=await buildWriterDocxDocument({blocks:[para('first'),{type:'pageBreak',fromPageIndex:0,toPageIndex:1},ordinary],assets:createWriterDocxAssetResolver([])});
 const xml=await(await JSZip.loadAsync(doc.bytes)).file('word/document.xml')!.async('string');expect(xml).toContain('w:before="840"');expect(xml).not.toContain('w:line="840"');
});
it('CF: source-only measured alignment preserves native text origin without changing flow alignment',async()=>{
 const table:PortableTableBlock={type:'table',elementId:'table',pageIndex:0,columnWidths:[100],rows:[{minHeight:40,cells:[{width:100,style:{padding:2,sourceInsets:{left:25,right:0,top:0,bottom:0},sourceAlignment:'left'},children:[{...para('cell'),alignment:'right'}]}]}]};
 const fixed=applySourceBlockLayout([table],map([['table',{x:100,y:100,width:100,height:40}]]),[setup]);
 const render=async(blocks:PortableExportBlock[])=>{const result=await buildWriterDocxDocument({blocks,assets:createWriterDocxAssetResolver([]),sourcePageSetups:[setup]});return(await JSZip.loadAsync(result.bytes)).file('word/document.xml')!.async('string');};
 const physical=await render(fixed),flow=await render([table]);expect(physical).toContain('w:val="left"');expect(physical).toMatch(/<w:left [^>]*w:w="500"/);expect(flow).toContain('w:val="right"');expect(flow).toMatch(/<w:left [^>]*w:w="40"/);
});

describe('measured native whitespace advance',()=>{
 it('CF: positive width difference is apportioned only to real spaces at twip resolution',()=>{
  const delta=sourceSpaceAdvance(100.13,90,4)!;
  expect(delta).toBe(2.5);
  expect(90+4*delta).toBeLessThanOrEqual(100.13);
  expect(sourceSpaceAdvance(90,100,4)).toBeUndefined();
  expect(sourceSpaceAdvance(100,90,0)).toBeUndefined();
  expect(sourceSpaceAdvance(NaN,90,4)).toBeUndefined();
 });
 it('CF: changed text, missing evidence and authored spacing are not overwritten',()=>{
  const input=para('source');
  expect(fitSourceParagraphAdvances(input,[{text:'Changed',width:200}],300)).toBe(input.children);
  expect(fitSourceParagraphAdvances(input,undefined,300)).toBe(input.children);
  const authored={...input,children:[{text:input.children[0].text,style:{...input.children[0].style,letterSpacing:1}}]};
  expect(fitSourceParagraphAdvances(authored,[{text:authored.children[0].text,width:200}],300)).toBe(authored.children);
 });
 it('GF: existing Word character spacing serializes measured spaces without changing literal text or size',async()=>{
  const input=para('source');
  const delta=sourceSpaceAdvance(100,90,2)!;
  const output={...input,children:[{text:'A',style:{fontSize:10}},{text:' ',style:{fontSize:10,letterSpacing:delta}},{text:'B',style:{fontSize:10}}]};
  const doc=await buildWriterDocxDocument({blocks:[output],assets:createWriterDocxAssetResolver([]),sourcePageSetups:[setup]});
  const xml=await(await JSZip.loadAsync(doc.bytes)).file('word/document.xml')!.async('string');
  expect(xml).toContain('w:spacing w:val="100"');
  expect(xml).toContain('w:sz w:val="20"');expect(xml).toContain('>A</w:t>');expect(xml).toContain('>B</w:t>');
 });
});

describe('physical empty-cell paragraph mark custody',()=>{
 const empty=(style={fontFamily:'Arial',fontSize:9.75,bold:false,italic:true}):PortableParagraphBlock=>({...para('empty'),children:[{text:'',style}]});
 const xmlFor=async(paragraphs:PortableParagraphBlock[],physical=true,sourceFlow=false)=>{
  const block:PortableTableBlock={type:'table',elementId:'table',pageIndex:0,columnWidths:[150],...(physical?{sourceWidth:150}:{}),rows:paragraphs.map(p=>({minHeight:13,cells:[{width:150,style:{padding:0,sourceInsets:{top:0,bottom:0,left:0,right:0}},children:[p]}]}))};
  const before=JSON.stringify(block);
  const doc=await buildWriterDocxDocument({blocks:[block],assets:createWriterDocxAssetResolver([]),...(physical?{sourcePageSetups:[setup]}:{}),sourceFlowBoundaries:sourceFlow});
  expect(JSON.stringify(block)).toBe(before);
  return (await JSZip.loadAsync(doc.bytes)).file('word/document.xml')!.async('string');
 };
 const marks=(xml:string)=>xml.match(/<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*?<w:rPr>[\s\S]*?<\/w:rPr><\/w:pPr>/g)??[];
 it('CF1: serialize existing empty run font and half-point size on the paragraph mark',async()=>{
  const xml=await xmlFor([empty()]);expect(marks(xml)).toHaveLength(1);
  expect(marks(xml)[0]).toContain('w:ascii="Arial"');expect(marks(xml)[0]).toContain('w:sz w:val="20"');
 });
 it('CF2: retain explicit false weight and italic without inventing a reading',async()=>{
  const xml=await xmlFor([empty()]);expect(marks(xml)[0]).toMatch(/<w:b w:val="(?:false|0)"\/>/);
  expect(marks(xml)[0]).toContain('<w:i/>');expect(xml).not.toMatch(/<w:t[^>]*>[^<]+<\/w:t>/);
 });
 it('CF3: ordinary text and a space are not treated as empty paragraphs',async()=>{
  expect(marks(await xmlFor([para('ordinary'),{...empty(),children:[{text:' ',style:{fontFamily:'Arial',fontSize:10}}]}]))).toHaveLength(0);
 });
 it('CF4: unknown, invalid or ambiguous typography and equations do not invent mark style',async()=>{
  const invalid=[{...empty(),children:[{text:'',style:{fontSize:10}}]},{...empty(),children:[{text:'',style:{fontFamily:'Arial'}}]},{...empty(),children:[{text:'',style:{fontFamily:'Arial',fontSize:0}}]},{...empty(),children:[...empty().children,...empty().children]},{...empty(),equationText:'x=1'}];
  expect(marks(await xmlFor(invalid))).toHaveLength(0);
 });
 it('CF5: physical rows retain growing minima, edited text stays editable',async()=>{
  const edited={...empty(),children:[{text:'New reading\nSecond line\nThird line',style:{fontFamily:'Arial',fontSize:10}}]};
  const xml=await xmlFor([empty(),edited]);expect(xml.match(/w:hRule="atLeast"/g)).toHaveLength(2);expect(xml.match(/<w:br\/>/g)).toHaveLength(2);expect(marks(xml)).toHaveLength(1);
 });
 it('GF1: authored table and natural flow remain unchanged',async()=>{
  expect(marks(await xmlFor([empty()],false))).toHaveLength(0);expect(marks(await xmlFor([empty()],false,true))).toHaveLength(0);
 });
 it('GF2: ordinary body blank paragraph is not given a physical-cell mark',async()=>{
  const doc=await buildWriterDocxDocument({blocks:[empty()],assets:createWriterDocxAssetResolver([])});
  expect(marks(await(await JSZip.loadAsync(doc.bytes)).file('word/document.xml')!.async('string'))).toHaveLength(0);
 });
});

describe('measured footer field typography',()=>{
 const measured={top:755,bottom:765,fontFamily:'Arial',fontSize:8.46,bold:false,italic:true,numberFormat:'page-of' as const,numberRight:540};
 const build=async (sourceDocxFooter: typeof measured | Partial<typeof measured> | undefined, source=true,footerPageNumbers=true)=>{
  const options={...setup,footerPageNumbers,sourceDocxFooter:sourceDocxFooter as typeof measured|undefined};
  const before=JSON.stringify(options);
  const result=await buildWriterDocxDocument({blocks:[para('body')],assets:createWriterDocxAssetResolver([]),...(source?{sourcePageSetups:[options]}:{pageSetup:options})});
  expect(JSON.stringify(options)).toBe(before);
  const zip=await JSZip.loadAsync(result.bytes);
  const footer=zip.file('word/footer1.xml');return footer?footer.async('string'):'';
 };
 const mark=(xml:string)=>xml.match(/<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*?<w:rPr>[\s\S]*?<\/w:rPr><\/w:pPr>/)?.[0]??'';
 it('CF1 preserves the source font and rounded size on calculated field results',async()=>{
  const xml=await build(measured);expect(mark(xml)).toContain('w:ascii="Arial"');expect(mark(xml)).toContain('w:sz w:val="17"');
 });
 it('CF2 retains dynamic PAGE and NUMPAGES fields',async()=>{
  const xml=await build(measured);expect(xml).toContain('PAGE');expect(xml).toContain('NUMPAGES');expect(xml.match(/<w:instrText/g)).toHaveLength(2);
 });
 it('CF3 preserves measured false bold and italic',async()=>{
  const xml=await build(measured);expect(mark(xml)).toMatch(/<w:b w:val="(?:false|0)"\/>/);expect(mark(xml)).toContain('<w:i/>');
 });
 it('CF4 leaves missing or invalid measurement unmodified',async()=>{
  for(const input of [undefined,{...measured,fontSize:0},{...measured,fontSize:NaN},{...measured,fontFamily:undefined}])expect(mark(await build(input))).toBe('');
 });
 it('CF5 retains the existing slash page-number format',async()=>{
  const xml=await build({...measured,numberFormat:'slash' as never});expect(xml).toContain('NUMPAGES');expect(xml).toContain(' / ');
 });
 it('GF1 leaves ordinary authored footers without measured typography unchanged',async()=>{
  expect(mark(await build(undefined,false))).toBe('');
 });
 it('GF2 does not add a footer when numbering is disabled',async()=>{
  expect(await build(measured,true,false)).toBe('');
 });
});

describe('physical row budget without horizontal compression',()=>{
 it('CF1 one measured vertical side leaves remaining budget to other side',()=>expect(fitSourceVerticalInsets(12,20,{padding:6,sourceInsets:{top:5,left:3}})).toEqual({sourceInsets:{top:5,bottom:3,left:3}}));
 it('CF2 both measured sides remain unchanged',()=>expect(fitSourceVerticalInsets(12,20,{padding:6,sourceInsets:{top:5,bottom:2}})).toEqual({sourceInsets:{top:5,bottom:2}}));
 it('CF3 unknown sides share remaining budget',()=>expect(fitSourceVerticalInsets(12,20,{padding:6})).toEqual({sourceInsets:{top:4,bottom:4}}));
 it('CF4 does not force measured content into smaller row',()=>expect(fitSourceVerticalInsets(18,20,{sourceInsets:{top:5}})).toBeUndefined());
 it('CF5 preserves explicit zero',()=>expect(fitSourceVerticalInsets(12,20,{padding:6,sourceInsets:{top:0}})?.sourceInsets).toEqual({top:0,bottom:6}));
 it('GF1 preserves original horizontal and source style',()=>{const s={padding:6,sourceInsets:{left:1,right:2,top:4}};const before=JSON.stringify(s);expect(fitSourceVerticalInsets(12,20,s)?.sourceInsets).toEqual({left:1,right:2,top:4,bottom:4});expect(JSON.stringify(s)).toBe(before);});
 it('GF2 nonfinite and nonpositive budgets return no projection',()=>{expect(fitSourceVerticalInsets(NaN,20,undefined)).toBeUndefined();expect(fitSourceVerticalInsets(1,0,undefined)).toBeUndefined();});
});

it('CF: measured physical row keeps horizontal padding when vertical space is tighter',()=>{
 const table:PortableTableBlock={type:'table',elementId:'table',pageIndex:0,columnWidths:[100],rows:[{minHeight:18,cells:[{width:100,rowSpan:1,style:{padding:6,sourceInsets:{top:2}},children:[para('cell')]}]}]};
 const fixed=applySourceBlockLayout([table],map([['table',{x:100,y:100,width:100,height:18}]]),[setup])[0] as PortableTableBlock;
 const style=fixed.rows[0].cells[0].style!;expect(style.padding).toBe(6);expect(style.sourceInsets?.top).toBe(2);expect(style.sourceInsets?.bottom).toBeLessThan(6);expect(table.rows[0].cells[0].style?.sourceInsets).toEqual({top:2});
});

describe('source cell text width matches actual Word margins',()=>{
 it('CF1 unknown margins use the existing renderer fallback',()=>expect(sourceCellTextWidth(100,undefined,undefined,undefined,undefined)).toBe(88));
 it('CF2 explicit zero is preserved',()=>expect(sourceCellTextWidth(100,0,0,0,undefined)).toBe(100));
 it('CF3 measured left plus unknown right',()=>expect(sourceCellTextWidth(100,6,0,0,{left:2})).toBe(92));
 it('CF4 independent measured insets and paragraph indents',()=>expect(sourceCellTextWidth(100,6,4,3,{left:2,right:5})).toBe(86));
 it('CF5 invalid inset uses renderer fallback',()=>expect(sourceCellTextWidth(100,6,0,0,{left:NaN,right:-1})).toBe(88));
 it('GF1 narrow source remains narrow instead of inventing positive width',()=>expect(sourceCellTextWidth(8,6,0,0,undefined)).toBe(-4));
 it('GF2 input geometry is immutable',()=>{const i={left:2,right:5};sourceCellTextWidth(100,6,4,3,i);expect(i).toEqual({left:2,right:5});});
});

describe('measured table overflow consumes only existing source whitespace',()=>{
 const cell=(pitch=12,top=2,bottom=1,text='Reading')=>({width:100,style:{sourceInsets:{top,bottom}},children:[{...para('cell'),typography:{before:undefined,after:undefined,left:undefined,right:undefined,firstLine:undefined,line:undefined,linePoints:pitch,tabInterval:undefined,tabStops:undefined},children:[{text,style:{fontFamily:'Arial',fontSize:10}}]}]});
 const table=(rows:PortableTableBlock['rows']):PortableTableBlock=>({type:'table',elementId:'table',pageIndex:0,columnWidths:[100],rows});
 it('CF1 charges only positive measured row excess',()=>expect(estimateSourceTableOverflow(table([{minHeight:10,cells:[cell()]},{minHeight:20,cells:[cell()]}]))).toBe(5));
 it('CF2 competing columns are max, not summed; successive rows accumulate',()=>expect(estimateSourceTableOverflow(table([{minHeight:10,cells:[cell(),cell(14)]},{minHeight:12,cells:[cell()]}]))).toBe(10));
 it('CF3 multiline pitch and measured insets remain independent',()=>expect(estimateSourceTableOverflow(table([{minHeight:20,cells:[cell(12,2,1,'A\nB')]}]))).toBe(7));
 it('CF4 ambiguous spans, unmeasured margins and invalid heights do not invent excess',()=>expect(estimateSourceTableOverflow(table([{minHeight:10,cells:[{...cell(),rowSpan:2},{...cell(),style:{sourceInsets:{top:5}}},cell(0)]},{minHeight:NaN,cells:[cell()]}]))).toBe(0));
 it('CF5 subtracts only existing next gap, never makes spacing negative or changes rows',()=>{
  const input=table([{minHeight:10,cells:[cell()]}]);const before=JSON.stringify(input);
  const blocks=[input,para('next')];
  const wide=applySourceBlockLayout(blocks,map([['table',{x:100,y:100,width:100,height:10}],['next',{x:100,y:125,width:100,height:10}]]),[setup]);
  expect((wide[1] as PortableParagraphBlock).typography?.before).toBe(10);
  const narrow=applySourceBlockLayout(blocks,map([['table',{x:100,y:100,width:100,height:10}],['next',{x:100,y:112,width:100,height:10}]]),[setup]);
  expect((narrow[1] as PortableParagraphBlock).typography?.before).toBe(0);expect(JSON.stringify(input)).toBe(before);
  expect((wide[0] as PortableTableBlock).rows[0].minHeight).toBe(10);
 });
 it('GF1 ignores blank, tab and math readings rather than changing authored values',()=>expect(estimateSourceTableOverflow(table([{minHeight:1,cells:[cell(12,2,1,''),cell(12,2,1,'A\tB'),{...cell(),children:[{...para('equation'),equationText:'x=1'}]}]}]))).toBe(0));
 it('GF2 no source placement means original flow stays untouched',()=>{const input=table([{minHeight:10,cells:[cell()]}]);const blocks=[input,para('next')];expect(applySourceBlockLayout(blocks,new Map(),[setup])).toEqual(blocks);});
});
