import {test,expect} from '@playwright/test';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import JSZip from 'jszip';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';

test('twelve actual painted source figures survive native editable Word publication',async({page},info)=>{
 test.setTimeout(240000);
 await stubNativeFilePickers(page);await page.goto('./');
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
 const captions:string[]=[];
 for(let p=0;p<4;p++){
  const sheet=pdf.addPage([600,792]);
  sheet.drawText('SOURCE SHEET '+(p+1),{x:40,y:752,size:14,font});
  for(let j=0;j<3;j++){
   const index=p*3+j+1,y=620-j*210;
   const image=await page.evaluate(index=>{
    const c=document.createElement('canvas');c.width=720;c.height=180;
    const ctx=c.getContext('2d')!;ctx.fillStyle='white';ctx.fillRect(0,0,720,180);
    ctx.strokeStyle='#163755';ctx.lineWidth=6;ctx.strokeRect(35,25,650,130);
    ctx.fillStyle='#163755';ctx.fillRect(70,70,80+index*19,35);
    ctx.beginPath();ctx.arc(525,90,20+index*2,0,2*Math.PI);ctx.stroke();
    return c.toDataURL('image/png').split(',')[1];
   },index);
   sheet.drawImage(await pdf.embedPng(Buffer.from(image,'base64')),{x:50,y,width:360,height:90});
   const caption='Figure '+index+'. Unit diagram';captions.push(caption);
   sheet.drawText(caption,{font,x:50,y:y-17,size:11});
  }
 }
 const bytes=await pdf.save(),chooser=page.waitForEvent('filechooser');
 await page.getByRole('button',{name:'Browse Files',exact:true}).click();
 await(await chooser).setFiles({name:'twelve-source-figures.pdf',mimeType:'application/pdf',buffer:Buffer.from(bytes)});
 await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
 await page.getByRole('button',{name:'OCR',exact:true}).click();
 await page.getByTestId('run-ocr-button').click();
 await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.',{timeout:180000});
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('ocr-export-docx-btn').click()]);
 const docx=await readFile(await download.path()),zip=await JSZip.loadAsync(docx);
 const xml=await zip.file('word/document.xml')!.async('string');
 const rels=await zip.file('word/_rels/document.xml.rels')!.async('string');
 const media=Object.keys(zip.files).filter(k=>/^word\/media\/.+\.(png|jpg|jpeg)$/i.test(k));
 const path=info.outputPath('source.pdf');await mkdir(dirname(path),{recursive:true});
 await Promise.all([writeFile(path,bytes),writeFile(info.outputPath('editable.docx'),docx),writeFile(info.outputPath('expected-captions.json'),JSON.stringify(captions,null,2))]);
 expect(xml.match(/<w:drawing(?:\s|>)/g)).toHaveLength(12);
 expect(media).toHaveLength(12);
 for(const file of media){expect((await zip.file(file)!.async('uint8array')).length).toBeGreaterThan(0);expect(rels).toContain(file.slice('word/'.length));}
 for(const caption of captions)expect(xml.split(caption)).toHaveLength(2);
 process.stdout.write('DOCX_FIGURE_CORPUS '+JSON.stringify({sourcePages:4,figures:12,media:media.length,docxBytes:docx.length})+'\n');
});
