import type { OcrRegion } from '@/core/ocr/ocrRegionModel';
import React from 'react';
import type { OcrJobRunnerPageInput } from '@/core/ocr/ocrJobRunner';
import { useShallow } from 'zustand/react/shallow';
import { useOcrStore } from '@/core/ocr/ocrStore';
import type { OcrTableBlock } from '@/core/ocr/types';
import { listOcrReviewTables,findOcrReviewCellOwner } from '@/core/ocr/selectOcrReviewTable';
import type { OcrExecutionPolicy } from '@/core/ocr/ocrExecutionPolicy';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import {
  createOcrWriterInsertionCandidate,
  upsertOcrWriterInsertionCandidate,
  type OcrWriterInsertionQueueState,
} from '@/core/ocr/ocrWriterInsertion';
import { OcrResultSummary } from '../OcrResultSummary';
import { NativeReadingReviewPanel } from './NativeReadingReviewPanel';
import { collectMeasuredScriptReviews,collectEngineeringLiteralReviews } from '@/core/ocr/ocrConfidence';
import { OcrConfidenceLegend } from '../OcrConfidenceLegend';
import { OcrLowConfidencePanel } from '../OcrLowConfidencePanel';
import { OcrCorrectionPanel } from '../OcrCorrectionPanel';
import { OcrRegionReviewWorkspace } from './OcrRegionReviewWorkspace';
import { OcrTableReviewWorkspace } from './OcrTableReviewWorkspace';
import { OcrWriterInsertionWorkspace } from './OcrWriterInsertionWorkspace';
import { OcrFormFieldsPanel } from '../forms/OcrFormFieldsPanel';
import { OcrSearchBox } from '../search/OcrSearchBox';

// Re-exports and certification markers:
// OcrRegionActionPanel, OcrTableReviewPanel, OcrWriterInsertPanel, ocr-region-document-guidance
export { OcrRegionReviewWorkspace } from './OcrRegionReviewWorkspace';
export { OcrTableReviewWorkspace } from './OcrTableReviewWorkspace';
export { OcrWriterInsertionWorkspace } from './OcrWriterInsertionWorkspace';
export { OcrFormFieldsPanel } from '../forms/OcrFormFieldsPanel';
export { OcrSearchBox } from '../search/OcrSearchBox';
export { OcrDiffModal } from '../diff/OcrDiffModal';
export { OcrRegionActionPanel } from '../OcrRegionActionPanel';
export { OcrTableReviewPanel } from '../OcrTableReviewPanel';
export { OcrWriterInsertPanel } from '../OcrWriterInsertPanel';

export interface OcrReviewWorkspaceProps {
  documentFingerprint: string;
  selectedPages: number[];
  pages?: OcrJobRunnerPageInput[];
  pdfBytes?: Uint8Array | null;
  showPageReview?: boolean;
  showAreaReview?: boolean;
  showAreaSelectionHelp?: boolean;
  processingPolicy?: OcrExecutionPolicy;
  paddlePreviewPdfBytes?: Uint8Array | null;
  writerInsertionQueue: OcrWriterInsertionQueueState;
  onWriterInsertionQueueChange: React.Dispatch<React.SetStateAction<OcrWriterInsertionQueueState>>;
  onInsertWriterElements?: (
    elements: WriterElementV2[],
  ) => void | Promise<void>;
}

export const OcrReviewWorkspace: React.FC<OcrReviewWorkspaceProps> = ({
  documentFingerprint,
  selectedPages,
  pages,
  pdfBytes = null,
  showPageReview = true,
  showAreaReview = true,
  showAreaSelectionHelp = true,
  processingPolicy,
  paddlePreviewPdfBytes,
  writerInsertionQueue,
  onWriterInsertionQueueChange,
  onInsertWriterElements,
}) => {
  const store = useOcrStore(useShallow((state) => ({
    confidenceSummary: state.confidenceSummary,
    correctedResult: state.correctedResult,
    rawResult:state.result,
    lowConfidenceWords: state.lowConfidenceWords,
    regions: state.regions,
    reviewFocus: state.reviewFocus,
    searchIndex: state.searchIndex,
  })));
  const [selectedLowConfidenceWordId, setSelectedLowConfidenceWordId] = React.useState<string | null>(null);
  const [selectedRegionId, setSelectedRegionId] = React.useState<string | null>(null);
  const [lastRegionTableBlock, setLastRegionTableBlock] = React.useState<{region:OcrRegion;block:OcrTableBlock} | null>(null);

  React.useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- document switches must reset document-scoped review state before stale selections remain actionable. */
    setSelectedLowConfidenceWordId(null);
    setSelectedRegionId(null);
    setLastRegionTableBlock(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [documentFingerprint]);

  React.useEffect(() => {
    if (
      store.reviewFocus?.source === 'region'
      && store.reviewFocus.documentFingerprint === documentFingerprint
      && store.reviewFocus.targetId
    ) {
      /* eslint-disable-next-line react-hooks/set-state-in-effect -- focus target from canvas OCR Area drag immediately selects that region for mark/equation review. */
      setSelectedRegionId(store.reviewFocus.targetId);
    }
  }, [documentFingerprint, store.reviewFocus]);

  const currentResult = store.correctedResult?.documentFingerprint === documentFingerprint
    ? store.correctedResult
    : null;

  const currentRegions = React.useMemo(
    () => store.regions.filter(
      (region) => region.documentFingerprint === documentFingerprint,
    ),
    [documentFingerprint, store.regions],
  );

  const currentLowConfidenceWords = React.useMemo(
    () => (currentResult ? store.lowConfidenceWords : []),
    [currentResult, store.lowConfidenceWords],
  );

  const reviewWords=React.useMemo(()=>{
    if(!currentResult)return currentLowConfidenceWords;
    const candidates=[...collectEngineeringLiteralReviews(currentResult,store.rawResult),...collectMeasuredScriptReviews(currentResult),...currentLowConfidenceWords];
    const owned=new Set<string>();return candidates.filter(item=>{const key=JSON.stringify([item.pageIndex,item.word.id]);if(owned.has(key))return false;owned.add(key);return true;});
  },[currentResult,currentLowConfidenceWords,store.rawResult]);

  const currentConfidenceSummary = currentResult
    ? store.confidenceSummary
    : null;

  const documentTables = React.useMemo(() => currentResult
    ? listOcrReviewTables(currentResult, selectedPages)
    : [], [currentResult, selectedPages]);
  const [tableChoice,setTableChoice]=React.useState<{document:string;key:string}|null>(null);
  const [cellFocus,setCellFocus]=React.useState<{document:string;key:string;id:string;request:number}|null>(null);
  const focusSequence=React.useRef(0);
  const documentTable = (tableChoice?.document===documentFingerprint
    ? documentTables.find(table=>table.key===tableChoice.key) : undefined)??documentTables[0];
  const documentTableBlock=documentTable?.block??null;

  const currentRegion = currentRegions.find(region=>region.id===selectedRegionId);
  const regionTableBlock=showAreaReview&&lastRegionTableBlock?.region===currentRegion?lastRegionTableBlock?.block:null;
  const activeTableBlock=regionTableBlock??(showPageReview?documentTableBlock:null)??null;

  const currentWriterInsertionQueue = React.useMemo<OcrWriterInsertionQueueState>(() => ({
    candidates: writerInsertionQueue.candidates.filter(
      (candidate) => candidate.element.documentFingerprint === documentFingerprint,
    ),
  }), [documentFingerprint, writerInsertionQueue.candidates]);

  const selectedRegion = React.useMemo(() => {
    if (!selectedRegionId) return null;
    return currentRegions.find((region) => region.id === selectedRegionId) ?? null;
  }, [
    currentRegions,
    selectedRegionId,
  ]);

  const selectedLowConfidenceWord = React.useMemo(() => {
    if (!selectedLowConfidenceWordId) {
      return null;
    }

    return reviewWords.find(
      (item) => JSON.stringify([item.pageIndex,item.word.id]) === selectedLowConfidenceWordId,
    )?.word ?? null;
  }, [
    reviewWords,
    selectedLowConfidenceWordId,
  ]);

  const handleCurrentWriterInsertionQueueChange = React.useCallback((nextQueue: OcrWriterInsertionQueueState) => {
    onWriterInsertionQueueChange((current) => ({
      candidates: [
        ...current.candidates.filter(
          (candidate) => candidate.element.documentFingerprint !== documentFingerprint,
        ),
        ...nextQueue.candidates,
      ],
    }));
  }, [
    documentFingerprint,
    onWriterInsertionQueueChange,
  ]);

  const queueWriterElement = React.useCallback((element: WriterElementV2, source: 'ocrRegion' | 'ocrTableReview') => {
    onWriterInsertionQueueChange((current) =>
      upsertOcrWriterInsertionCandidate(
        current,
        createOcrWriterInsertionCandidate({
          source,
          element,
        }),
      ),
    );
  }, [onWriterInsertionQueueChange]);

  const hasReviewContent =
    Boolean(currentResult)
    || currentRegions.length > 0
    || currentWriterInsertionQueue.candidates.length > 0;

  if (!hasReviewContent) {
    return (
      <div
        className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
        data-testid="ocr-review-workspace-empty"
      >
        <span data-testid="ocr-review-empty" className="sr-only">
          Empty OCR review workspace
        </span>
        <span className="font-semibold text-slate-900 dark:text-slate-50">
          Nothing to review yet.
        </span>{' '}
        Run OCR to show confidence, search, corrections, regions, tables, and Writer insertion.
      </div>
    );
  }

  return (
    <div
      className="space-y-3"
      data-testid="ocr-review-workspace"
    >
      {currentResult ? (
        <div
          hidden={!showPageReview}
          className="space-y-2"
          data-testid="ocr-review-workspace-summary"
        >
          <OcrResultSummary
            result={currentResult}
            confidenceSummary={currentConfidenceSummary}
            lowConfidenceCount={currentLowConfidenceWords.length}
          />
          <NativeReadingReviewPanel result={currentResult} pdfBytes={useOcrStore.getState().sourceFingerprintMismatch?null:pdfBytes} onInspect={target=>{
            const matching=target.ref.cellId?findOcrReviewCellOwner(documentTables,{pageIndex:target.pageIndex,pageId:target.pageId,blockId:target.ref.blockId,cellId:target.ref.cellId}):undefined;
            if(matching&&target.ref.cellId){setLastRegionTableBlock(null);setTableChoice({document:documentFingerprint,key:matching.key});setCellFocus({document:documentFingerprint,key:matching.key,id:target.ref.cellId,request:++focusSequence.current});}
            useOcrStore.getState().focusOcrTarget({documentFingerprint,pageId:target.pageId,pageIndex:target.pageIndex,bbox:target.ref.ownerRect,targetId:target.ref.cellId??target.ref.blockId,source:'search',label:'Source visibility review'});
          }}/>
          <OcrConfidenceLegend compact />
          <OcrSearchBox
            key={documentFingerprint}
            document={currentResult}
            supplementalIndex={store.searchIndex}
            onActiveMatchChange={(activeMatch) => {
              if (!activeMatch) {
                const state = useOcrStore.getState();
                if (state.reviewFocus?.source === 'search'
                  && state.reviewFocus.documentFingerprint === documentFingerprint) {
                  state.clearOcrFocus();
                }
                return;
              }
              useOcrStore.getState().focusOcrTarget({
                documentFingerprint,
                pageIndex: activeMatch.pageIndex,
                bbox: activeMatch.bbox,
                targetId: activeMatch.id,
                source: 'search',
                label: activeMatch.matchedText,
              });
            }}
          />
        </div>
      ) : null}

      {reviewWords.length > 0 || selectedLowConfidenceWord ? (
        <div
          hidden={!showPageReview}
          className="space-y-2"
          data-testid="ocr-review-workspace-corrections"
        >
          <OcrLowConfidencePanel
            words={reviewWords}
            selectedWordId={selectedLowConfidenceWord?.id}
            selectedPageIndex={selectedLowConfidenceWord?.pageIndex}
            onSelectWord={(item) => {
              setSelectedLowConfidenceWordId(JSON.stringify([item.pageIndex,item.word.id]));
              useOcrStore.getState().focusOcrTarget({
                documentFingerprint,
                pageIndex: item.pageIndex,
                bbox: item.word.bbox,
                targetId: item.word.id,
                source: 'lowConfidence',
                label: item.word.text,
              });
            }}
          />
          <OcrCorrectionPanel
            word={selectedLowConfidenceWord}
            documentFingerprint={documentFingerprint}
            sourcePdfBytes={paddlePreviewPdfBytes}
          />
        </div>
      ) : null}

      {currentRegions.length > 0 || currentResult ? (
        <OcrRegionReviewWorkspace
          documentFingerprint={documentFingerprint}
          regions={currentRegions}
          selectedRegionId={selectedRegionId}
          visible={showAreaReview}
          showSelectionHelp={showAreaSelectionHelp}
          processingPolicy={processingPolicy}
          paddlePreviewPdfBytes={paddlePreviewPdfBytes}
          onSelectRegionId={setSelectedRegionId}
          pages={pages}
          pdfBytes={pdfBytes}
          onRegionTableFound={(tableBlock) => setLastRegionTableBlock(tableBlock&&selectedRegion?{region:selectedRegion,block:tableBlock}:null)}
          onWriterElementCreated={(element) => queueWriterElement(element, 'ocrRegion')}
          onInsertWriterElements={onInsertWriterElements}
        />
      ) : null}

      {showPageReview&&!regionTableBlock&&documentTables.length>1&&<label className="block text-xs">Detected table <select aria-label="Detected document table" className="w-full rounded border bg-transparent p-1" value={documentTable?.key??''} onChange={event=>setTableChoice({document:documentFingerprint,key:event.target.value})}>
        {documentTables.map((entry,index)=><option key={entry.key} value={entry.key}>Page {(entry.block.pageIndex??0)+1} — table {index+1} ({entry.block.rows.length} rows)</option>)}
      </select></label>}
      {activeTableBlock ? (
        <OcrTableReviewWorkspace
          key={regionTableBlock?`region:${selectedRegion?.id}:${activeTableBlock.id}`:`${documentFingerprint}:${documentTable?.key}`}
          viewportTransform={regionTableBlock?undefined:documentTable?.viewportTransform}
          geometryProvenance={regionTableBlock?selectedRegion?.geometryProvenance:documentTable?.geometryProvenance}
          persistSourceCorrections={!regionTableBlock}
          pdfBytes={!regionTableBlock&&!useOcrStore.getState().sourceFingerprintMismatch?pdfBytes:null}
          focusCell={!regionTableBlock&&cellFocus?.document===documentFingerprint&&cellFocus.key===documentTable?.key?cellFocus:undefined}
          documentFingerprint={documentFingerprint}
          tableBlock={activeTableBlock}
          selectedRegion={regionTableBlock ? selectedRegion : null}
          onAcceptTableElement={(element) => onInsertWriterElements
            ? onInsertWriterElements([{...element,id:element.id+'-'+globalThis.crypto.randomUUID()}])
            : queueWriterElement(element, 'ocrTableReview')}
          directInsertion={!!onInsertWriterElements}
        />
      ) : null}

      {currentResult ? (
        <div hidden={!showPageReview}><OcrFormFieldsPanel ocrResult={currentResult} /></div>
      ) : null}

      {currentWriterInsertionQueue.candidates.length > 0 ? (
        <OcrWriterInsertionWorkspace
          queue={currentWriterInsertionQueue}
          onQueueChange={handleCurrentWriterInsertionQueueChange}
          onInsertElements={onInsertWriterElements}
        />
      ) : null}
    </div>
  );
};

export default OcrReviewWorkspace;
