import { useCalloutStore } from '@/core/callout/store';
import { useEditorStore } from '@/core/editor/store';
import { useSessionStore } from '@/core/session/store';

/** Mark on the live Normal PDF, not a detached preview or an earlier source. */
export function beginOcrAreaSelection(documentFingerprint:string):boolean {
  const session=useSessionStore.getState();
  if(!documentFingerprint || session.documentKey!==documentFingerprint
    || !(session.workingBytes?.byteLength || session.originalBytes?.byteLength))return false;
  const editor=useEditorStore.getState();
  const area=useCalloutStore.getState();
  editor.setActiveMode('annotate');
  editor.setActiveTool('select');
  editor.setSidebarTab('ocr');
  editor.setMobileDrawerOpen(false);
  editor.setMobileSheetOpen(false);
  area.setPendingOcrRegion(null);
  area.setActiveTool('ocr-region');
  return true;
}

/** Return to the same OCR workspace after marking an area. */
export function revealOcrWorkspace(mobile:boolean) {
  const editor=useEditorStore.getState();
  editor.setSidebarTab('ocr');
  if(editor.leftPanelWidth<10)editor.setLeftPanelWidth(24);
  if(mobile) {
    editor.setMobileSheetOpen(false);
    editor.setMobileDrawerOpen(true);
  }
}
