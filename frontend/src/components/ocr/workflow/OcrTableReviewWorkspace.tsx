import { createOcrRegion } from '@/core/ocr/ocrRegionModel';
import React from 'react';
import type { OcrTableBlock, OcrAffineTransform } from '@/core/ocr/types';
import type { OcrRegion } from '@/core/ocr/ocrRegionModel';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import { createReviewedOcrTableWriterElement } from '@/core/ocr/ocrWriterInsertion';
import { saveOcrTableReviewCorrections,revertOcrTableReviewCorrections,readCurrentOcrTableReview } from './saveOcrTableReviewCorrections';
import { OcrTableReviewPanel } from '../OcrTableReviewPanel';

export interface OcrTableReviewWorkspaceProps {
  documentFingerprint: string;
  tableBlock: OcrTableBlock;
  selectedRegion?: OcrRegion | null;
  onAcceptTableElement: (element: WriterElementV2, summary: string) => void | Promise<void>;
  directInsertion?: boolean;
  viewportTransform?: OcrAffineTransform;
  geometryProvenance?: 'pdf-user-space-v2';
  persistSourceCorrections?: boolean;
  focusCell?:{id:string;request:number};
  pdfBytes?:Uint8Array|null;
}

export const OcrTableReviewWorkspace: React.FC<OcrTableReviewWorkspaceProps> = ({
  documentFingerprint,
  tableBlock,
  selectedRegion,
  onAcceptTableElement,
  directInsertion=false,
  viewportTransform, geometryProvenance, persistSourceCorrections=false,focusCell,pdfBytes,
}) => {
  const [lastAcceptedSummary, setLastAcceptedSummary] = React.useState<string | null>(null);
  const [failure,setFailure]=React.useState('');
  const [inserting,setInserting]=React.useState(false);
  const pending=React.useRef(false);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clear summary when the reviewed table changes
    setLastAcceptedSummary(null);
  }, [documentFingerprint, tableBlock]);

  return (
    <div
      className="space-y-2"
      data-testid="ocr-review-workspace-table"
    >
      <OcrTableReviewPanel
        tableBlock={tableBlock}
        viewportTransform={viewportTransform}
        focusCell={focusCell}
        sourceRetry={persistSourceCorrections&&geometryProvenance==='pdf-user-space-v2'&&pdfBytes?{pdfBytes,documentFingerprint}:undefined}
        readCurrentTable={persistSourceCorrections?()=>readCurrentOcrTableReview(documentFingerprint,tableBlock):undefined}
        onSaveCorrections={persistSourceCorrections?model=>saveOcrTableReviewCorrections(documentFingerprint,tableBlock,model):undefined}
        onRevertCorrections={persistSourceCorrections?()=>revertOcrTableReviewCorrections(documentFingerprint,tableBlock):undefined}
        inserting={inserting}
        directInsertion={directInsertion}
        onAcceptTable={(tableData) => {
          if(pending.current)return;
          const summary = `${tableData.rows.length} rows × ${tableData.columns.length} columns`;
          const region=selectedRegion??createOcrRegion({
            id:tableBlock.id,documentFingerprint,pageIndex:tableBlock.pageIndex??0,pageId:tableBlock.pageId,
            bbox:tableBlock.bbox??tableBlock.rect,mode:'table',geometryProvenance,
          });
          const element=createReviewedOcrTableWriterElement({documentFingerprint,region,tableData});
          setFailure('');
          try{
            const result=onAcceptTableElement(element,summary);
            if(!result){setLastAcceptedSummary(summary);return;}
            pending.current=true;setInserting(true);
            void result.then(()=>setLastAcceptedSummary(summary)).catch(error=>{
              setFailure(error instanceof Error?error.message:String(error));
            }).finally(()=>{pending.current=false;setInserting(false);});
          }catch(error){setFailure(error instanceof Error?error.message:String(error));}
        }}
      />
      {failure&&<p role="alert">{failure}</p>}
      {lastAcceptedSummary ? (
        <p
          className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
          data-testid="ocr-table-accepted-summary"
        >
          {directInsertion?'Table inserted:':'OCR table accepted:'} {lastAcceptedSummary}
        </p>
      ) : null}
    </div>
  );
};

export default OcrTableReviewWorkspace;
