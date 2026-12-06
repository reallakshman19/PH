import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { DocumentMutationOwner } from '@/core/session/mutationOwner';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import type { GuidedRegionOcrResult } from '@/core/ocr/guidedRegionOcr';
import { GuidedPdfOcr } from './GuidedPdfOcr';

const mocks=vi.hoisted(()=>({
  current:vi.fn(), review:vi.fn(), handoff:vi.fn(), copy:vi.fn(), insert:vi.fn(),
}));
vi.mock('@/core/session/mutationOwner',()=>({isDocumentMutationOwnerCurrent:mocks.current}));
vi.mock('@/core/ocr/guidedRegionOcr',()=>({getGuidedRegionOcrSettings:vi.fn(),reviewGuidedOcrRegion:mocks.review,guidedRegionIntent:vi.fn()}));
vi.mock('@/core/ocr/sourceRegionOcrRequest',()=>({openCompletedSourceRegionOcr:mocks.handoff}));
vi.mock('@/core/ocr/guidedRegionTableToWriter',()=>({guidedRegionTableToWriter:()=>({element:{},warnings:[]})}));
vi.mock('@/core/ocr/ocrWriterBridge',()=>({insertOcrTableIntoCurrentWriter:mocks.insert}));
vi.mock('@/hooks/useCapabilities',()=>({useCapabilities:()=>({mode:'static'})}));
vi.mock('@/adapters/equation/MathJaxAdapter',()=>({renderToSvg:vi.fn()}));

const testPdf={} as PDFDocumentProxy;
const page={pageNumber:2,getViewport:()=>({width:600,height:800,convertToPdfPoint:(x:number,y:number)=>[x,800-y]})} as PDFPageProxy;
const owner={session:{documentKey:'pdf-test'}} as DocumentMutationOwner;
const region:SourceRegion={
  id:'crop-2',name:'Selected crop',pageNumber:2,rect:{x:10,y:20,width:140,height:160},
  view:'unknown',scale:'unknown',lines:'unknown',
};
const word={id:'w1',pageIndex:1,text:'Measured 2.4 mm',normalizedText:'Measured 2.4 mm',confidence:0.99,bbox:{x:20,y:25,width:40,height:10}};
const result:GuidedRegionOcrResult={
  kind:'text',sourceImage:new Uint8Array(),nativeWords:[word],words:[word],width:4,height:4,mode:'native',incomplete:false,
};
const table:GuidedRegionOcrResult={
  kind:'table',sourceImage:new Uint8Array(),nativeWords:[],width:4,height:4,table:null,nativeByCell:new Map(),
};

function mount(options:Partial<Parameters<typeof GuidedPdfOcr>[0]>={}){
  return render(<GuidedPdfOcr document={testPdf} page={page} owner={owner} region={region}
    onBack={vi.fn()} onRedraw={vi.fn()} {...options}/>);
}

beforeEach(()=>{
  vi.resetAllMocks();
  mocks.current.mockReturnValue(true);
  mocks.review.mockResolvedValue(result);
  mocks.copy.mockResolvedValue(undefined);
  vi.stubGlobal('createImageBitmap',vi.fn().mockResolvedValue({close:vi.fn()}));
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('independent source crop OCR',()=>{
  it('waits for explicit Read and preserves the original result on explicit handoff',async()=>{
    const onBack=vi.fn(),onHandoff=vi.fn();
    mount({onBack,onHandoff});
    expect(screen.getByRole('heading',{name:'Region based OCR · Page 2'})).toHaveFocus();
    for(const name of ['Text','Ruled table','Equation','Text · Low contrast']){
      expect(screen.getByRole('radio',{name})).toBeVisible();
    }
    fireEvent.click(screen.getByRole('radio',{name:'Text · Low contrast'}));
    expect(mocks.review).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Read this area'}));
    expect(await screen.findByTestId('guided-region-ocr-text')).toHaveTextContent('Measured 2.4 mm');
    expect(mocks.review).toHaveBeenCalledWith(expect.objectContaining({
      document:testPdf,page,owner,region:{...region,ocrProfile:'low-contrast'},signal:expect.any(AbortSignal),
    }));
    expect(mocks.handoff).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(screen.getAllByRole('button',{name:'Back to PDF'})).toHaveLength(1);
    expect(screen.getByRole('button',{name:'Redraw region'})).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'Review this area in OCR'}));
    expect(onHandoff).toHaveBeenCalledOnce();
    expect(onBack).not.toHaveBeenCalled();
    expect(mocks.handoff).toHaveBeenCalledWith(expect.objectContaining({initialResult:result,region:{...region,ocrProfile:'low-contrast'}}));
  });

  it('copies a corrected draft without changing recognition evidence',async()=>{
    const previous=Object.getOwnPropertyDescriptor(navigator,'clipboard');
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:mocks.copy}});
    try {
      mount();
      fireEvent.click(screen.getByRole('button',{name:'Read this area'}));
      const editor=await screen.findByText('Edit a copy of the text');
      fireEvent.click(editor);
      fireEvent.change(screen.getByRole('textbox',{name:'Reviewed text'}),{target:{value:'Measured 2.45 mm'}});
      expect(screen.getByTestId('guided-region-ocr-text')).toHaveTextContent('Measured 2.4 mm');
      fireEvent.click(screen.getByRole('button',{name:'Copy reviewed text'}));
      await waitFor(()=>expect(mocks.copy).toHaveBeenCalledWith('Measured 2.45 mm'));
      expect(mocks.handoff).not.toHaveBeenCalled();
      expect(result.words[0]?.text).toBe('Measured 2.4 mm');
    }finally{
      if(previous)Object.defineProperty(navigator,'clipboard',previous);
      else Reflect.deleteProperty(navigator,'clipboard');
    }
  });

  it('does not insert a read table and aborts pending work on changing type or leaving',async()=>{
    mocks.review.mockResolvedValueOnce(table);
    mount();
    fireEvent.click(screen.getByRole('radio',{name:'Ruled table'}));
    fireEvent.click(screen.getByRole('button',{name:'Read this area'}));
    expect(await screen.findByRole('button',{name:'Insert Table'})).toBeVisible();
    expect(mocks.insert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Change reading type'}));
    let resolve!: (value:GuidedRegionOcrResult)=>void;
    mocks.review.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    fireEvent.click(screen.getByRole('radio',{name:'Equation'}));
    fireEvent.click(screen.getByRole('button',{name:'Read this area'}));
    await waitFor(()=>expect(mocks.review).toHaveBeenCalledTimes(2));
    const pending=mocks.review.mock.calls.at(-1)?.[0];
    expect(pending.region.ocrProfile).toBe('equation');
    fireEvent.click(screen.getByRole('button',{name:'Change reading type'}));
    expect(pending.signal.aborted).toBe(true);
    await act(async()=>resolve(result));
    expect(screen.queryByTestId('guided-region-ocr-text')).not.toBeInTheDocument();
    expect(mocks.handoff).not.toHaveBeenCalled();
  });

  it('revokes the Writer insertion lease immediately when leaving the dedicated view',async()=>{
    mocks.review.mockResolvedValueOnce(table);
    let validator!:()=>boolean;
    mocks.insert.mockImplementation((_element,isCurrent:()=>boolean)=>{
      validator=isCurrent;
      return new Promise(()=>{});
    });
    const onBack=vi.fn();
    mount({onBack});
    fireEvent.click(screen.getByRole('radio',{name:'Ruled table'}));
    fireEvent.click(screen.getByRole('button',{name:'Read this area'}));
    fireEvent.click(await screen.findByRole('button',{name:'Insert Table'}));
    await waitFor(()=>expect(mocks.insert).toHaveBeenCalledOnce());
    expect(validator()).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Back to PDF'}));
    expect(onBack).toHaveBeenCalledOnce();
    expect(validator()).toBe(false);
  });

  it('rejects a stale source before reading and does not hand off stale results',async()=>{
    mount();
    mocks.current.mockReturnValue(false);
    fireEvent.click(screen.getByRole('button',{name:'Read this area'}));
    expect(screen.getByRole('alert')).toHaveTextContent('The source PDF changed');
    expect(mocks.review).not.toHaveBeenCalled();
    mocks.current.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button',{name:'Read this area'}));
    const button=await screen.findByRole('button',{name:'Review this area in OCR'});
    mocks.current.mockReturnValue(false);
    fireEvent.click(button);
    expect(mocks.handoff).not.toHaveBeenCalled();
  });
});
