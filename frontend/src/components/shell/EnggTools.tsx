import React from 'react';
import { ClipboardList, ScanText, Shapes } from 'lucide-react';
import { OpenCadDrawingButton } from '@/components/cad/StandaloneCadWorkspace';

export type PdfEnggTool = 'canvas' | 'mto' | 'ocr';
type PdfAction = (tool: PdfEnggTool) => void;
type PdfTools = { run: PdfAction; busy: boolean };
type EnggContextValue = {
  pdfTools: PdfTools | null;
  setPdfTools: React.Dispatch<React.SetStateAction<PdfTools | null>>;
  focusTool: (tool: PdfEnggTool) => void;
  toolRefs: React.RefObject<Partial<Record<PdfEnggTool, HTMLButtonElement | null>>>;
};

const EnggContext = React.createContext<EnggContextValue | null>(null);
const tools = [
  { id: 'canvas', label: 'Convert to Canvas', Icon: Shapes },
  { id: 'mto', label: 'Read MTO', Icon: ClipboardList },
  { id: 'ocr', label: 'Region based OCR', Icon: ScanText },
] as const;

export function EnggToolsProvider({ children }: React.PropsWithChildren) {
  const [pdfTools, setPdfTools] = React.useState<PdfTools | null>(null);
  const toolRefs = React.useRef<Partial<Record<PdfEnggTool, HTMLButtonElement | null>>>({});
  const focusTool = React.useCallback((tool: PdfEnggTool) => toolRefs.current[tool]?.focus(), []);
  const value = React.useMemo(() => ({ pdfTools, setPdfTools, focusTool, toolRefs }), [pdfTools, focusTool]);
  return <EnggContext.Provider value={value}>{children}</EnggContext.Provider>;
}

export function useEnggTools() {
  return React.useContext(EnggContext);
}

export function EnggTools({ mobile }: { mobile: boolean }) {
  const context = useEnggTools();
  const pdfTools = context?.pdfTools;
  return (
    <div role="group" aria-label="Engineering tools" className={mobile ? "grid w-full min-w-0 grid-cols-2 gap-1 py-1" : "flex shrink-0 items-center gap-1 whitespace-nowrap"}>
      <OpenCadDrawingButton mobile={mobile} />
      {tools.map(({ id, label, Icon }) => (
        <button key={id} type="button"
          ref={(element) => { if (context) context.toolRefs.current[id] = element; }}
          title={pdfTools ? label : 'Open a PDF to use this tool'}
          disabled={!pdfTools || pdfTools.busy}
          onClick={() => pdfTools?.run(id)}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded border px-2 text-xs font-semibold hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800 ${mobile ? "min-h-11 min-w-0" : "h-7"}`}>
          <Icon size={16} aria-hidden="true" />{label}
        </button>
      ))}
    </div>
  );
}
