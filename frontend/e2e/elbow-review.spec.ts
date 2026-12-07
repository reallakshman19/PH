import { openCanvasPdfTools } from './fixtures/enggTools';
import {expect,test} from '@playwright/test';
import {PDFDocument,appendBezierCurve,lineTo,moveTo,setLineWidth,stroke} from 'pdf-lib';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';

test('requires four tangents for an elbow and confirms only a drawn flange', async ({page})=>{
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
  // Two edge-on raised rims at the west end only. Each is one native
  // stroked group with a closed rim and two shoulders that reach the walls.
  const flange=(wall:number,back:number,face:number)=>{
    const move=(x:number,y:number)=>moveTo(x,400-y),line=(x:number,y:number)=>lineTo(x,400-y);
    p.pushOperators(setLineWidth(.6),
      move(back,141),line(face,141),line(face,178),line(back,178),line(back,141),
      move(wall,148),line(back,145),move(wall,171),line(back,174),stroke());
  };
  flange(365,361,357);flange(348,351,354);
  // In the other view, two distinct lower arcs can each match the upper
  // outline. A stroke match is not permission to draw a connector.
  for(const y of [203,208,208.7]){
    p.pushOperators(setLineWidth(.5),moveTo(386.5,400-y),
      appendBezierCurve(396.5,400-y-12,416.5,400-y-12,426.5,400-y),stroke());
  }
  await stubNativeFilePickers(page);await page.goto('/');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'elbow-proofs.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await openCanvasPdfTools(page);
  const inspector=page.getByTestId('pdf-vector-port-panel');
  await inspector.getByRole('button',{name:'CAD Shapes',exact:true}).click();
  await inspector.getByTestId('port-page-vectors-btn').click();
  const v=page.getByTestId('source-cad-preview');await v.getByRole('button',{name:'Scaled Plan',exact:true}).click();
  const controls=v.getByTestId('scaled-plan-calibration'), tool=v.getByTestId('elbow-review'), canvas=v.getByTestId('source-cad-canvas');
  const at=async(x:number,y:number)=>{
    await canvas.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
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
    await expect(tool.getByText('Select the opposite curved outline.',{exact:true})).toBeVisible();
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
  await tool.getByText('Review drawn flanges',{exact:true}).click();
  const flangeReceipt=tool.getByTestId('flange-receipt');
  await tool.getByRole('button',{name:'Check flange at violet end'}).click();
  await expect(flangeReceipt).toContainText('Unresolved');
  await tool.getByRole('button',{name:'Check projected outlines'}).click();
  const projected=tool.getByTestId('projected-flange-evidence');
  await expect(projected).toContainText('3 candidate outlines · 2 matching pairs. Connector unresolved.');
  await expect(keep).toBeDisabled();
  await tool.getByRole('button',{name:'Check flange at blue end'}).click();
  await expect(projected).toHaveCount(0);
  await expect(flangeReceipt).toContainText('blue elbow-side');
  await at(354,158); // wrong face must not count
  await expect(flangeReceipt).toContainText('blue elbow-side');
  await at(357,158);
  await expect(flangeReceipt).toContainText('orange straight-side');
  await at(354,158);
  await expect(flangeReceipt).toContainText('Confirmed 2D flange connector');
  await expect(keep).toBeDisabled();
  await controls.getByRole('button',{name:'Redraw plan area'}).click();
  await expect(flangeReceipt).toHaveCount(0);
  await page.getByRole('button',{name:'Back to PDF'}).click();
  await expect(page.locator('[data-annotation-type="line"]')).toHaveCount(0);
});
