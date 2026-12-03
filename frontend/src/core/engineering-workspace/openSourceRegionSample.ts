import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { isDocumentOpenIntentCurrent } from '@/core/session/documentOpenIntent';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { exportPdfHubWriterProject } from '@/core/writer-v2/export/projectZip';
import { commitStagedWriterProjectImport, revokeStagedWriterProjectImport, stageStandaloneWriterProject,
  type StandaloneWriterProjectOperation } from '@/core/writer-v2/export/projectImportController';
import { SAMPLE_DRAWING_REGION, SAMPLE_SCAN_REGION, SOURCE_REGION_SAMPLE_NAME } from './sourceRegionSampleDefinition';

async function syntheticTablePng():Promise<Uint8Array> {
  const canvas=document.createElement('canvas');
  canvas.width=1200;canvas.height=650;
  const ctx=canvas.getContext('2d');
  if(!ctx)throw new Error('This browser could not create the practice scan.');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,1200,650);
  ctx.strokeStyle='#222';ctx.lineWidth=6;
  const x=[42,461,837,1150], y=[36,171,312,457,605];
  ctx.beginPath();
  for(const px of x){ctx.moveTo(px,y[0]);ctx.lineTo(px,y.at(-1)!);}
  for(const py of y){ctx.moveTo(x[0],py);ctx.lineTo(x.at(-1)!,py);}
  ctx.stroke();
  ctx.fillStyle='#171717';ctx.font='52px sans-serif';ctx.textBaseline='middle';
  for(const [row,values] of [['Sample','Reading','Unit'],['A','18.5','kN'],['B','-9.77','kN'],['C','12','kN']].entries()){
    for(const [column,value] of values.entries())ctx.fillText(value,x[column]+25,(y[row]+y[row+1])/2);
  }
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(
    value=>value?resolve(value):reject(new Error('Could not encode the practice scan.')),'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

export async function openSourceRegionSample(input:{
  owner:DocumentMutationOwner; openIntent:number; signal:AbortSignal;
  writerBefore:Pick<ReturnType<typeof useWriterV2Store.getState>,'elements'|'assetRecords'|'documentMeta'>;
}):Promise<void> {
  const {owner,openIntent,signal,writerBefore}=input;
  const current=()=>{
    const writer=useWriterV2Store.getState();
    return !signal.aborted && !owner.session.workingBytes && !owner.session.activeRevisionId &&
      isDocumentOpenIntentCurrent(openIntent)&&isDocumentMutationOwnerCurrent(owner)&&
      writer.elements===writerBefore.elements&&writer.assetRecords===writerBefore.assetRecords&&writer.documentMeta===writerBefore.documentMeta;
  };
  const check=()=>{if(!current())throw new Error('The workspace changed before the sample could open.');};
  check();
  const {PDFDocument,StandardFonts,rgb}=await pdfLib();
  const doc=await PDFDocument.create();
  doc.setTitle(SOURCE_REGION_SAMPLE_NAME);
  const font=await doc.embedFont(StandardFonts.Helvetica);
  const drawing=doc.addPage([500,400]);
  const stroke=rgb(.12,.22,.35), black=rgb(.08,.12,.17);
  drawing.drawText('01 / Practice drawing', {x:45,y:338,size:23,font,color:black});
  drawing.drawText('Synthetic NTS plan. The marked region contains two centerline strokes.', {x:45,y:310,size:11,font,color:black});
  drawing.drawText('A', {x:75,y:184,size:14,font,color:black});
  drawing.drawText('B', {x:404,y:184,size:14,font,color:black});
  drawing.drawLine({start:{x:95,y:205},end:{x:235,y:205},thickness:2,color:stroke});
  drawing.drawLine({start:{x:249,y:205},end:{x:400,y:205},thickness:2,color:stroke});
  drawing.drawLine({start:{x:60,y:95},end:{x:430,y:95},thickness:1,color:stroke});
  drawing.drawText('This reference line is outside the marked region.', {x:60,y:73,size:11,font,color:black});

  const scanned=doc.addPage([500,400]);
  scanned.drawText('02 / Practice scan', {x:45,y:353,size:23,font,color:black});
  scanned.drawText('The table below is a raster image, not selectable PDF text.', {x:45,y:328,size:11,font,color:black});
  scanned.drawImage(await doc.embedPng(await syntheticTablePng()), {x:45,y:65,width:410,height:240});

  const originalPdfBytes=await doc.save();
  check();
  const project=await exportPdfHubWriterProject({originalPdfBytes,documentFingerprint:'source-region-practice-v1',
    elements:[],engineering:{objects:[],calibrations:{},regions:[SAMPLE_DRAWING_REGION,SAMPLE_SCAN_REGION]}});
  check();
  const projectFile=new File([new Uint8Array(project.bytes)],SOURCE_REGION_SAMPLE_NAME+'.pdfhub.zip',{type:'application/zip'});
  const operation:StandaloneWriterProjectOperation={operationId:`region-practice-${openIntent}`,
    generation:owner.generation,openIntent,signal,isMounted:()=>!signal.aborted,isCurrent:current};
  const stage=await stageStandaloneWriterProject(projectFile,operation);
  try{
    check();
    await commitStagedWriterProjectImport(stage,operation,{
      source:'WORKSPACE_PICKER',fileName:SOURCE_REGION_SAMPLE_NAME+'.pdf',saveHandle:null,
    });
  } finally {revokeStagedWriterProjectImport(stage);}
}
