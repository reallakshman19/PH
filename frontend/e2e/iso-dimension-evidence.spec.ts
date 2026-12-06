import { openEngineeringWorkspaceTools } from './fixtures/enggTools';
import { expandRegionTools } from './fixtures/sourceRegionSelection';
import {expect,test} from '@playwright/test';
import {PDFDocument,StandardFonts,clip,endPath,lineTo,moveTo,rectangle,setLineWidth,stroke} from 'pdf-lib';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';

test('shows a drawn ISO dimension span on demand without creating an annotation or length',async({page})=>{
  await stubNativeFilePickers(page);
  const pdf=await PDFDocument.create(),sheet=pdf.addPage([230,175]),font=await pdf.embedFont(StandardFonts.Helvetica);
  sheet.pushOperators(rectangle(0,0,230,175),clip(),endPath(),setLineWidth(.308));
  for(const [ax,ay,bx,by] of [[50,50,105,50],[105,50,160,50],[50,50,20,32],[160,50,140,38]]){
    sheet.pushOperators(moveTo(ax,175-ay),lineTo(bx,175-by),stroke());
  }
  sheet.drawText('337',{x:100,y:130,size:8,font});
  await page.goto('./');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'generated-iso-span.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
  const pdfArea=page.getByRole('region',{name:'Normal PDF'});
  await expect(pdfArea.locator('[data-page="1"] canvas').first()).toBeVisible({timeout:15000});
  await (await openEngineeringWorkspaceTools(page)).getByRole('button', { name: 'Open Canvas & MTO', exact: true }).click();
  const pane=page.getByRole('region',{name:'Canvas and MTO'});
  await pane.getByRole('button',{name:'Source Regions',exact:true}).click();
  await expandRegionTools(pane, 'More canvas tools');
  await pane.getByRole('button',{name:'Engineering V3 · whole page',exact:true}).click();
  const workspace=pane.getByRole('region',{name:'Engineering V3 workspace'});
  await workspace.getByLabel('Purpose',{exact:true}).selectOption('piping');
  await workspace.getByRole('combobox',{name:'View',exact:true}).selectOption('isometric');
  await workspace.getByRole('button',{name:'Reconstruct',exact:true}).click();
  const review=workspace.getByText('Review printed dimension evidence',{exact:true});
  await expect(review).toBeVisible({timeout:15000});
  await expect(workspace.getByRole('list',{name:'Observed ISO dimensions'})).toHaveCount(0);
  await review.click();
  await expect(workspace.getByRole('list',{name:'Observed ISO dimensions'})).toContainText('337 · 2 baseline segments · two observed witnesses');
  await expect(workspace.getByText(/does not assign a pipe length or change coordinates/)).toBeVisible();
  await expect(pdfArea.locator('[data-annotation-type]')).toHaveCount(0);
});
