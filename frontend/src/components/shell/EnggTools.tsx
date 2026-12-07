import React from 'react';
import { ChartLine, ClipboardList, ScanText, Shapes, PanelsTopLeft, Ruler } from 'lucide-react';
import { OpenCadDrawingButton, useCadDrawingPicker } from '@/components/cad/StandaloneCadWorkspace';

export type PdfEnggTool = 'canvas' | 'mto' | 'ocr' | 'chart';
type PdfAction = (tool: PdfEnggTool) => void;
export type EngineeringWorkspaceTool = 'canvas-workspace' | 'takeoff';
type PdfTools = { run: PdfAction; openWorkspace:(tool:EngineeringWorkspaceTool)=>void; busy: boolean };
type EnggContextValue = {
  pdfTools: PdfTools | null;
  openCadDrawing: () => void;
  setPdfTools: React.Dispatch<React.SetStateAction<PdfTools | null>>;
  focusTool: (tool: PdfEnggTool | EngineeringWorkspaceTool) => void;
  workspaceToolsHost: HTMLDivElement | null;
  setWorkspaceToolsHost: React.Dispatch<React.SetStateAction<HTMLDivElement | null>>;
  toolRefs: React.RefObject<Partial<Record<PdfEnggTool | EngineeringWorkspaceTool, HTMLButtonElement | null>>>;
};

const EnggContext = React.createContext<EnggContextValue | null>(null);
export const pdfEnggLabels = {
  canvas: 'Convert to Canvas',
  mto: 'Read MTO',
  ocr: 'Region based OCR',
  chart: 'Chart to Table',
} satisfies Record<PdfEnggTool, string>;

export const pdfEnggTools = [
  { id: 'canvas', Icon: Shapes },
  { id: 'mto', Icon: ClipboardList },
  { id: 'ocr', Icon: ScanText },
  { id: 'chart', Icon: ChartLine },
] as const;

export function EnggToolsProvider({ children }: React.PropsWithChildren) {
  const { launch, picker } = useCadDrawingPicker();
  const [pdfTools, setPdfTools] = React.useState<PdfTools | null>(null);
  const [workspaceToolsHost, setWorkspaceToolsHost] = React.useState<HTMLDivElement | null>(null);
  const toolRefs = React.useRef<Partial<Record<PdfEnggTool | EngineeringWorkspaceTool, HTMLButtonElement | null>>>({});
  const focusTool = React.useCallback((tool: PdfEnggTool | EngineeringWorkspaceTool) => toolRefs.current[tool]?.focus({preventScroll:true}), []);
  const value = React.useMemo(() => ({ pdfTools, setPdfTools, focusTool, toolRefs, workspaceToolsHost, setWorkspaceToolsHost, openCadDrawing: launch }), [pdfTools, focusTool, workspaceToolsHost, launch]);
  return <EnggContext.Provider value={value}>{children}{picker}</EnggContext.Provider>;
}

export function useEnggTools() {
  return React.useContext(EnggContext);
}

export function EnggTools({ mobile, scaleTool }: { mobile: boolean; scaleTool?: React.ReactNode }) {
  const context = useEnggTools();
  const pdfTools = context?.pdfTools;
  const [workspaceToolsOpen, setWorkspaceToolsOpen] = React.useState(false);
  const workspaceToolsAvailable = Boolean(pdfTools && !pdfTools.busy);
  const showWorkspaceTools = workspaceToolsAvailable && workspaceToolsOpen;
  const workspaceToolsId = React.useId();
  return (
    <div className={mobile ? "w-full min-w-0" : "py-0.5"}>
    <div role="group" aria-label="Engineering tools" className={mobile ? "grid w-full min-w-0 grid-cols-2 gap-1 py-1" : "flex shrink-0 items-center gap-1 whitespace-nowrap"}>
      {context && <OpenCadDrawingButton mobile={mobile} onOpen={context.openCadDrawing} /> }
      {([{id:'canvas-workspace',label:'Canvas',Icon:PanelsTopLeft},{id:'takeoff',label:'MTO Takeoff',Icon:Ruler}] as const)
        .map(({id,label,Icon})=><button key={id} type="button" disabled={!pdfTools||pdfTools.busy}
          ref={element=>{if(context)context.toolRefs.current[id]=element;}}
          title={pdfTools?label:'Open a PDF, open a CAD drawing, or create a blank Canvas'}
          onClick={()=>pdfTools?.openWorkspace(id)}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded border px-2 text-xs font-semibold hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800 ${mobile?"min-h-11 min-w-0":"h-7"}`}>
          <Icon size={16} aria-hidden="true"/>{label}
        </button>)}
      {pdfEnggTools.map(({ id, Icon }) => (
        <button key={id} type="button"
          ref={(element) => { if (context) context.toolRefs.current[id] = element; }}
          title={pdfTools ? pdfEnggLabels[id] : 'Open a PDF to use this tool'}
          disabled={!pdfTools || pdfTools.busy}
          onClick={() => pdfTools?.run(id)}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded border px-2 text-xs font-semibold hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800 ${mobile ? "min-h-11 min-w-0" : "h-7"}`}>
          <Icon size={16} aria-hidden="true" />{pdfEnggLabels[id]}
        </button>
      ))}
      {scaleTool && <div className="flex items-center">{scaleTool}</div>}
      <button type="button" disabled={!workspaceToolsAvailable} aria-expanded={showWorkspaceTools}
        aria-controls={workspaceToolsId}
        onClick={() => setWorkspaceToolsOpen((open) => !open)}
        className={`rounded border px-2 text-left text-xs font-semibold hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800 ${mobile ? "min-h-11" : "h-7"}`}>
        Workspace tools
      </button>
    </div>
    <div id={workspaceToolsId} hidden={!showWorkspaceTools}
      ref={showWorkspaceTools ? context?.setWorkspaceToolsHost : undefined} />
    </div>
  );
}
