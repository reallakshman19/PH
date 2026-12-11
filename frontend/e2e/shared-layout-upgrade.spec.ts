import {test,expect} from '@playwright/test';
import {PDFDocument,StandardFonts,clipEvenOdd,endPath,pushGraphicsState,popGraphicsState,rectangle} from 'pdf-lib';
import JSZip from 'jszip';
import {readFile} from 'node:fs/promises';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';
test('actual rendered clipping does not become editable hidden text, and visible captionless pairs retain ownership',async({page})=>{
 test.setTimeout(180000);
 await stubNativeFilePickers(page);await page.goto('./');
 const pdf=await PDFDocument.create(),sheet=pdf.addPage([612,792]),font=await pdf.embedFont(StandardFonts.Helvetica);
 sheet.drawText('VISIBLE CONTROL',{x:60,y:740,size:12,font});
 const pairs=[['AB','ALPHA BETA'],['CD','CENTRAL DRIVE'],['EF','ELECTRIC FEED'],['GH','GENERAL HEATING'],['IJ','INLET JUNCTION'],['KL','KEYED LATCH'],['MN','MAIN NETWORK'],['OP','OUTPUT PORT']];
 pairs.forEach((row,i)=>row.forEach((text,j)=>sheet.drawText(text,{x:(j?361:179)-font.widthOfTextAtSize(text,10)/2,y:690-i*17,size:10,font})));
 sheet.pushOperators(pushGraphicsState(),rectangle(60,400,1,1),clipEvenOdd(),endPath());
 sheet.drawText('CLIPPED PRIVATE READING',{x:60,y:430,size:12,font});
 sheet.pushOperators(popGraphicsState());
 const bytes=await pdf.save(),chooser=page.waitForEvent('filechooser');
 await page.getByRole('button',{name:'Browse Files',exact:true}).click();
 await(await chooser).setFiles({name:'source-layout.pdf',mimeType:'application/pdf',buffer:Buffer.from(bytes)});
 await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
 await page.getByRole('tab',{name:'File',exact:true}).click();
 const command=page.getByRole('button',{name:'Convert PDF to Word',exact:true});
 const [download]=await Promise.all([page.waitForEvent('download',{timeout:150000}),command.click()]);
 const zip=await JSZip.loadAsync(await readFile((await download.path())!)),xml=await zip.file('word/document.xml')!.async('string');
 expect(xml).toContain('VISIBLE CONTROL');expect(xml).not.toContain('CLIPPED PRIVATE READING');
 expect(xml).toContain('<w:tbl>');
 for(const [key,value] of pairs){expect(xml).toContain('>'+key+'<');expect(xml).toContain(value);}
});
