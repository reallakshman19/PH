import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {buildWriterDocxDocument} from '../../writer-v2/export/docx/buildWriterDocxDocument';
import {createWriterDocxAssetResolver} from '../../writer-v2/export/docx/writerDocxAssetResolver';
import {WRITER_PAGE_PRESETS,type WriterPageSetupV2} from '../../writer-v2/types';
import type {PortableExportBlock} from '../../writer-v2/export/docx/types';
describe('six actual OOXML source section configurations',()=>{
 const base=WRITER_PAGE_PRESETS.Letter;
 const variants:WriterPageSetupV2[]=[base,{...base,width:842,height:595},{...base,width:842,height:595,marginLeft:48},
  {...base,width:842,height:595,marginLeft:48,runningHeader:'SECTION FOUR'},
  {...base,width:842,height:595,marginLeft:48,runningHeader:'SECTION FOUR',runningFooter:'SECTION FIVE',footerPageNumbers:true},
  {...base,width:842,height:595,marginLeft:48,runningHeader:'',runningFooter:'',footerPageNumbers:false}];
 it('preserves six physical sections including margin-only changes, header/footer and explicit clearing',async()=>{
  const blocks:PortableExportBlock[]=variants.flatMap((_,i)=>[
   ...(i?[{type:'pageBreak' as const,fromPageIndex:i-1,toPageIndex:i}]:[]),
   {type:'paragraph' as const,children:[{text:'SOURCE-SECTION-'+i,style:{}}]},
  ]);
  const out=await buildWriterDocxDocument({blocks,assets:createWriterDocxAssetResolver(undefined),sourcePageSetups:variants});
  const zip=await JSZip.loadAsync(out.bytes),xml=await zip.file('word/document.xml')!.async('string');
  expect(xml.match(/<w:sectPr[ >]/g)).toHaveLength(6);
  expect(xml.match(/SOURCE-SECTION-\d/g)).toEqual(variants.map((_,i)=>'SOURCE-SECTION-'+i));
  expect(xml).toMatch(/w:left="960"/);
  const headers=await Promise.all(Object.keys(zip.files).filter(k=>/^word\/header\d+\.xml$/.test(k)).map(k=>zip.file(k)!.async('string')));
  const footers=await Promise.all(Object.keys(zip.files).filter(k=>/^word\/footer\d+\.xml$/.test(k)).map(k=>zip.file(k)!.async('string')));
  expect(headers.some(h=>h.includes('SECTION FOUR'))).toBe(true);
  expect(headers.some(h=>!h.includes('SECTION FOUR'))).toBe(true);
  expect(footers.some(f=>f.includes('SECTION FIVE')&&f.includes('NUMPAGES'))).toBe(true);
  expect(footers.some(f=>!f.includes('SECTION FIVE'))).toBe(true);
 });
});
