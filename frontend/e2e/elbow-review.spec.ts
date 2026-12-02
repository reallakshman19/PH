import {expect,test} from '@playwright/test';
import {PDFDocument,appendBezierCurve,moveTo,setLineWidth,stroke} from 'pdf-lib';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';

test('keeps a reviewed elbow only with four tangents and refuses aligned gaps', async ({page})=>{
  await page.setViewportSize({width:1800,height:1400});
  const pdf=await PDFDocument.create(),p=pdf.addPage([500,400]);
  const pathLine=(ax:number,ay:number,bx:number,by:number)=>p.drawLine({start:{x:ax,y:400-ay},end:{x:bx,y:400-by},thickness:1});
  const elbow=(x:number,y:number,r:number)=>{
    const k=.5522847498*r;
    p.pushOperators(setLineWidth(1),moveTo(x,400-y+r),appendBezierCurve(x+k,400-y+r,x+r,400-y+k,x+r,400-y),stroke());
  };
  for(const [x,y,gap] of [[160,198,0],[365,201,17]]){
    for(const r of [30,53]){
      elbow(x,y,r);pathLine(x-77,y-r,x-gap,y-r);pathLine(x+r,y+gap,x+r,y+100);
    }
  }
  await stubNativeFilePickers(page);await page.goto('/');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'elbow-proofs.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await page.getByTitle('Takeoff',{exact:true}).click();
  const inspector=page.getByTestId('pdf-vector-port-panel');
  await inspector.getByRole('button',{name:'CAD Shapes',exact:true}).click();
  await inspector.getByTestId('port-page-vectors-btn').click();
  const v=page.getByTestId('source-cad-preview');await v.getByRole('button',{name:'Scaled Plan',exact:true}).click();
  const controls=v.getByTestId('scaled-plan-calibration'), tool=v.getByTestId('elbow-review'), canvas=v.getByTestId('source-cad-canvas');
  const at=async(x:number,y:number)=>{
    const b=await canvas.boundingBox();if(!b)throw new Error('Missing source canvas');
    const s=Math.min(b.width/500,b.height/400);
    await canvas.click({position:{x:x*s,y:y*s}});
  };
  await expect(tool.getByRole('button',{name:'Review elbow'})).toBeDisabled();
  await controls.getByRole('checkbox').check();
  await controls.getByRole('button',{name:'Select plan area'}).click();await at(40,40);await at(470,350);
  for(const [id,dim,points] of [['A','1000',[[60,75],[260,75]]],['B','800',[[55,100],[55,260]]]] as const){
    await controls.getByRole('textbox',{name:'Printed dimension in mm'}).fill(dim);
    await controls.getByRole('button',{name:'Capture dimension '+id}).click();
    for(const [x,y] of points)await at(x,y);
  }
  await controls.getByRole('button',{name:'Check calibration'}).click();
  const arm=tool.getByRole('button',{name:'Review elbow'}),keep=tool.getByRole('button',{name:'Keep elbow preview'});
  async function review(x:number,y:number){
    await arm.click();
    await at(x+53/Math.sqrt(2),y-53/Math.sqrt(2));
    await at(x+30/Math.sqrt(2),y-30/Math.sqrt(2));
    await expect(tool.getByTestId('elbow-pair-ready')).toContainText('0/4');
    await expect(keep).toBeDisabled();
    for(const [i,[a,b]] of [[x-40,y-53],[x+53,y+55],[x-40,y-30],[x+30,y+55]].entries()){
      await at(a,b);
      if(i<3)await expect(tool.getByTestId('elbow-pair-ready')).toContainText(`${i+1}/4`);
    }
  }
  await review(160,198);
  await expect(tool.getByTestId('elbow-receipt')).toContainText('candidate ready');
  await keep.click();
  await expect(tool.getByTestId('elbow-receipt')).toContainText('Kept for preview');
  await review(365,201);
  await expect(tool.getByTestId('elbow-receipt')).toContainText('Unresolved: no elbow centerline shown');
  await expect(keep).toBeDisabled();
  await page.getByRole('button',{name:'Return to 2D'}).click();
  await expect(page.locator('[data-annotation-type="line"]')).toHaveCount(0);
});
