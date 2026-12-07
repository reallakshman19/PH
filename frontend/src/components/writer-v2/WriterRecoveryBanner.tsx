import React from 'react';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { hasPublishedWriterProjectForSession } from '@/core/writer-v2/persistence/writerProjectPublication';
import {
  discardWriterDraftForCurrentDocument,
  loadWriterDraftForCurrentDocument,
  recoverWriterDraftForCurrentDocument,
  listWriterArchivedDraftsForCurrentDocument,
  restoreWriterArchivedDraftForCurrentDocument,
  type WriterArchivedDraftSummary,
} from '@/core/writer-v2/persistence/writerAutosave';
import { useToastStore } from '@/core/toast/store';

/**
 * Shows restore/discard controls when browser storage contains a Writer V2 draft.
 * Inputs: active session document; output: floating recovery UI; fallback: user can dismiss without mutation.
 */
export const WriterRecoveryBanner: React.FC = () => {
  const documentKey = useSessionStore((state) => state.documentKey);
  const fileName = useSessionStore((state) => state.fileName);
  const generation = useSessionStore(() => getDocumentSessionGeneration());

  const [draft, setDraft] = React.useState<{
    documentFingerprint: string;
    elementCount: number;
    assetCount: number;
    updatedAt: string;
  } | null>(null);

  const [dismissedForKey, setDismissedForKey] = React.useState<string | null>(null);
  const [archives,setArchives]=React.useState<WriterArchivedDraftSummary[]>([]);
  const [selectedArchive,setSelectedArchive]=React.useState('');
  const [notice,setNotice]=React.useState('');
  const [archiveKey,setArchiveKey]=React.useState<string|null>(null);
  const [manualRequest, setManualRequest] = React.useState({ sequence: 0, generation: -1 });
  const lastHandledManual = React.useRef(0);

  React.useEffect(() => {
    const request = () => {
      setDismissedForKey(null);
      setManualRequest(current => ({ sequence: current.sequence + 1, generation: getDocumentSessionGeneration() }));
    };
    document.addEventListener('docplane:writer-recovery', request);
    return () => document.removeEventListener('docplane:writer-recovery', request);
  }, []);

  React.useEffect(() => {
    let cancelled = false;

    const manual = manualRequest.generation === generation && manualRequest.sequence > lastHandledManual.current;
    const unavailable = (message: string) => {
      if (!manual || cancelled) return;
      lastHandledManual.current = manualRequest.sequence;
      useToastStore.getState().addToast({ type: 'info', title: 'Writer recovery', message });
    };

    async function checkDraft() {
      if (!documentKey || hasPublishedWriterProjectForSession(documentKey)) {
        unavailable('No separate Writer draft is available for this document.');
        setDraft(null);
        setArchives([]);setArchiveKey(null);
        return;
      }

      if (dismissedForKey === documentKey) {
        return;
      }

      const [result,versions]=await Promise.all([
        loadWriterDraftForCurrentDocument().catch(()=>null),
        listWriterArchivedDraftsForCurrentDocument().catch(()=>[]),
      ]);
      if (cancelled) return;
      if (manual && versions.length === 0 && !result?.document?.elements.length) {
        unavailable('No saved Writer draft was found for this document in this browser.');
      } else if (manual) {
        lastHandledManual.current = manualRequest.sequence;
      }
      setArchives(versions);setArchiveKey(documentKey);setSelectedArchive('');setNotice('');

      if (!result?.document || result.document.elements.length === 0) {
        setDraft(null);
        return;
      }

      setDraft({
        documentFingerprint: result.documentFingerprint,
        elementCount: result.document.elements.length,
        assetCount: result.assetCount,
        updatedAt: result.document.updatedAt,
      });
    }

    void checkDraft();

    return () => {
      cancelled = true;
    };
  }, [documentKey, generation, dismissedForKey, manualRequest]);

  if (!documentKey || dismissedForKey===documentKey || hasPublishedWriterProjectForSession(documentKey)
    ||(!draft||draft.documentFingerprint!==documentKey)&&!(archiveKey===documentKey&&archives.length)) {
    return null;
  }

  const dismiss = () => {
    setDismissedForKey(documentKey);
    setDraft(null);setArchives([]);setArchiveKey(null);
  };

  const recover = async () => {
    try{
      const result=selectedArchive?await restoreWriterArchivedDraftForCurrentDocument(selectedArchive):await recoverWriterDraftForCurrentDocument();
      if(getDocumentSessionGeneration()!==generation)return;
      if(result.changed){
        useToastStore.getState().addToast({type:'info',title:'Writer recovery',message:result.message,duration:10000});
        dismiss();
      }else setNotice(result.message);
    }catch(cause){if(getDocumentSessionGeneration()===generation)setNotice(String(cause));}
  };

  const discard = async () => {
    await discardWriterDraftForCurrentDocument();
    dismiss();
  };

  return (
    <div
      role="status"
      aria-label="Recover Writer V2 draft"
      style={{
        position: 'fixed',
        left: '50%',
        bottom: 32,
        transform: 'translateX(-50%)',
        zIndex: 460,
        width: 'min(640px, calc(100vw - 32px))',
        background: '#0f172a',
        color: '#ffffff',
        borderRadius: 12,
        boxShadow: '0 16px 44px rgba(15, 23, 42, 0.35)',
        padding: '12px 14px',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: 13,
            fontWeight: 800,
            marginBottom: 2,
          }}
        >
          Recover Writer draft?
        </div>
        <div
          style={{
            fontSize: 12,
            color: '#cbd5e1',
          }}
        >
          {draft ? <>Found {draft.elementCount} Writer object(s)
          {draft.assetCount > 0 ? ` and ${draft.assetCount} asset(s)` : ''} for{' '}
          {fileName ?? 'this document'}. Last saved {formatTimestamp(draft.updatedAt)}.</>
          : 'Independent Writer recovery versions are available.'}
        </div>
        {archiveKey===documentKey&&archives.length>0&&<select aria-label="Writer recovery version" value={selectedArchive}
          onChange={event=>setSelectedArchive(event.target.value)} style={{maxWidth:'100%',marginTop:6,color:'#0f172a'}}>
          <option value="">{draft?'Current saved draft':'Choose recovery version'}</option>
          {archives.map(version=><option key={version.name} value={version.name}>
            {formatTimestamp(version.updatedAt)} · {version.elementCount} objects · {version.assetCount} assets
          </option>)}
        </select>}
        {notice&&<p style={{fontSize:12,color:'#fde68a'}}>{notice}</p>}
      </div>

      <button
        type="button"
        onClick={recover}
        disabled={!draft&&!selectedArchive}
        style={primaryButtonStyle}
      >
        Restore
      </button>

      {draft&&!selectedArchive&&<button
        type="button"
        onClick={discard}
        style={secondaryButtonStyle}
      >
        Discard
      </button>}

      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss Writer draft recovery"
        style={ghostButtonStyle}
      >
        x
      </button>
    </div>
  );
};

function formatTimestamp(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleString();
}

const primaryButtonStyle: React.CSSProperties = {
  height: 30,
  border: '1px solid #38bdf8',
  background: '#0284c7',
  color: '#ffffff',
  borderRadius: 7,
  padding: '0 10px',
  fontSize: 12,
  fontWeight: 800,
  cursor: 'pointer',
};

const secondaryButtonStyle: React.CSSProperties = {
  height: 30,
  border: '1px solid #475569',
  background: '#1e293b',
  color: '#e2e8f0',
  borderRadius: 7,
  padding: '0 10px',
  fontSize: 12,
  fontWeight: 700,
  cursor: 'pointer',
};

const ghostButtonStyle: React.CSSProperties = {
  width: 28,
  height: 28,
  border: 'none',
  background: 'transparent',
  color: '#cbd5e1',
  fontSize: 20,
  lineHeight: 1,
  cursor: 'pointer',
};
