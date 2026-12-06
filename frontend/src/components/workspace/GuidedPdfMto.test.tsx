import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { act,cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react';
import type { PDFDocumentProxy,PDFPageProxy } from 'pdfjs-dist';
import type { GuidedRegionOcrResult } from '@/core/ocr/guidedRegionOcr';
import type { EngineeringObject } from '@/core/engineering-workspace/projectCodec';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import type { DocumentMutationOwner } from '@/core/session/mutationOwner';
import { exportMtoCsv } from '@/core/engineering-workspace/regionMto';
import { GuidedPdfMto } from './GuidedPdfMto';

const mock=vi.hoisted(()=>({
  read:vi.fn(), download:vi.fn(), showGeometry:vi.fn(), current:vi.fn(), readCurrent:vi.fn(),
}));
vi.mock('@/core/ocr/guidedRegionOcr',()=>({reviewGuidedOcrRegion:mock.read}));
vi.mock('@/core/document/download',()=>({downloadBlob:mock.download}));
vi.mock('@/core/session/mutationOwner',()=>({isDocumentMutationOwnerCurrent:mock.current}));
vi.mock('@/core/engineering-workspace/store',()=>({
  useEngineeringData:()=>({objects}),
  captureEngineeringData:mock.readCurrent,
  currentPdfSourceBytes:()=>new Uint8Array(),
}));
vi.mock('@/core/cad-modeling/canvasPresentation',async importActual=>({
  ...(await importActual<typeof import('@/core/cad-modeling/canvasPresentation')>()),
  useCanvasPresentation:{getState:()=>({showGeometry:mock.showGeometry})},
}));

const objects: EngineeringObject[] = [{
  id:'one',type:'line',origin:'vector',pageNumber:2,rect:{x:10,y:10,width:15,height:0},
  createdAt:1,updatedAt:1,data:{isPipeRun:true,branchName:'L-01',points:[10,10,25,10],coordinateSpace:'page'},
}];
const region: SourceRegion = {
  id:'crop',name:'Crop',pageNumber:2,rect:{x:0,y:0,width:200,height:200},view:'unknown',scale:'unknown',lines:'unknown',
};
const document={} as PDFDocumentProxy;
const page={pageNumber:2} as PDFPageProxy;
const owner={} as DocumentMutationOwner;
const originalUrl=Object.getOwnPropertyDescriptor(URL,'createObjectURL');
const originalRevoke=Object.getOwnPropertyDescriptor(URL,'revokeObjectURL');
function restoreDescriptor(key:string, descriptor:PropertyDescriptor|undefined) {
  if(descriptor)Object.defineProperty(URL,key,descriptor);
  else Reflect.deleteProperty(URL,key);
}
function fixture():GuidedRegionOcrResult {
  const nativeByCell=new Map<string,string>();
  const values=[['Tag','Material description','Qty','Unit'],['L-01','Pipe','6.50','m'],['L-02','Flange','2','ea']];
  const rows=values.map((row,y)=>row.map((value,x)=>{
    const id=`${y}:${x}`;
    if(y!==2)nativeByCell.set(id,value);
    return {id,text:value,sourceRect:{x:x*40,y:y*25,width:40,height:25},status:'candidate' as const};
  }));
  return {kind:'table',table:{width:160,height:75,recognitionStatus:'complete',rows},nativeByCell,
    sourceImage:new Uint8Array(),width:160,height:75,nativeWords:[]};
}
function setup(onHandoff?:()=>void){
  const onBack=vi.fn(),onRedraw=vi.fn();
  const ui=render(<GuidedPdfMto document={document} page={page} owner={owner} region={region} onBack={onBack} onRedraw={onRedraw} onHandoff={onHandoff}/>);
  return {...ui,onBack,onRedraw};
}
beforeEach(()=>{
  Object.defineProperty(URL,'createObjectURL',{configurable:true,value:()=> 'blob:review'});
  Object.defineProperty(URL,'revokeObjectURL',{configurable:true,value:vi.fn()});
  mock.current.mockReturnValue(true);
  mock.readCurrent.mockReturnValue({objects});
  mock.read.mockResolvedValue(fixture());
});
afterEach(()=>{
  cleanup();
  vi.resetAllMocks();
  restoreDescriptor('createObjectURL',originalUrl);
  restoreDescriptor('revokeObjectURL',originalRevoke);
});

describe('independent Read MTO',()=>{
  it('reads only the selected crop, preserves raw decimal values and exports edited checked data without Canvas handoff',async()=>{
    const {onBack,onRedraw}=setup();
    expect(await screen.findByRole('table',{name:'Editable material table'})).toBeVisible();
    expect(mock.read).toHaveBeenCalledWith(expect.objectContaining({document,page,owner,region:{...region,ocrProfile:'ruled-table'}}));
    expect(screen.getByLabelText('Quantity row 2')).toHaveValue('6.50');
    expect(screen.getByLabelText('Unit row 2')).toHaveValue('m');
    expect(screen.getByLabelText('Description row 3')).toHaveValue('Flange');
    expect(screen.getAllByText('OCR candidate')).toHaveLength(4);
    fireEvent.change(screen.getByLabelText('Description row 3'),{target:{value:'=HYPERLINK("x")'}});
    expect(screen.getByText('Edited')).toBeVisible();
    fireEvent.click(screen.getByLabelText('Select material row 3'));
    expect(screen.getByRole('button',{name:'Load checked to Canvas'})).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:'Export checked rows as CSV'}));
    const [blob,name]=mock.download.mock.calls[0];
    expect(name).toBe('material-table-page-2.csv');
    const contents=await new Promise<string>((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(reader.error);reader.readAsText(blob);
    });
    expect(contents).toMatch(/"L-02","'=HYPERLINK\(""x""\)","2","ea"/);
    expect(contents).not.toContain('L-01');
    expect(mock.showGeometry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Redraw region'}));
    expect(onRedraw).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button',{name:'Back to PDF'}));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('links only an original exact tag and rechecks source and geometry before the explicit handoff',async()=>{
    const onHandoff=vi.fn();
    const {onBack}=setup(onHandoff);
    await screen.findByRole('table',{name:'Editable material table'});
    fireEvent.click(screen.getByLabelText('Select material row 2'));
    const load=screen.getByRole('button',{name:'Load checked to Canvas'});
    expect(load).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Tag row 2'),{target:{value:'edited'}});
    expect(load).toBeDisabled();
    expect(mock.showGeometry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Read table again'}));
    await screen.findByRole('table',{name:'Editable material table'});
    fireEvent.click(screen.getByLabelText('Select material row 2'));
    mock.readCurrent.mockReturnValueOnce({objects:[...objects]});
    fireEvent.click(screen.getByRole('button',{name:'Load checked to Canvas'}));
    expect(screen.getByRole('alert')).toHaveTextContent('Canvas geometry changed');
    expect(mock.showGeometry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Select material row 2'));
    fireEvent.click(screen.getByRole('button',{name:'Load checked to Canvas'}));
    expect(mock.showGeometry).toHaveBeenCalledExactlyOnceWith(['one'],'piping',2);
    expect(onHandoff).toHaveBeenCalledOnce();
    expect(onBack).not.toHaveBeenCalled();
  });

  it('aborts when the user leaves and ignores a now-stale result',async()=>{
    let complete!: (value:GuidedRegionOcrResult)=>void;
    mock.read.mockReturnValue(new Promise(resolve=>{complete=resolve;}));
    const {unmount}=setup();
    await waitFor(()=>expect(mock.read).toHaveBeenCalledOnce());
    const signal:AbortSignal=mock.read.mock.calls[0][0].signal;
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async()=>{complete(fixture());});
    expect(mock.showGeometry).not.toHaveBeenCalled();
    expect(mock.download).not.toHaveBeenCalled();
  });
});

it('escapes delimiters and neutralizes spreadsheet formula prefixes without changing literal signed quantities',()=>{
  const pdf=(value:string)=>({value,evidence:'PDF text' as const});
  expect(exportMtoCsv([{tag:pdf(' +X'),description:pdf('a, "b"\nc'),quantity:pdf('-2.50'),unit:pdf('@x')}]))
    .toContain(`"' +X","a, ""b""\nc","-2.50","'@x"`);
});
