import {
  ArrowUpRight, Circle, Crop, Download, Eraser, Upload, FilePlus2, FolderOpen, GitMerge, HelpCircle, Highlighter,
  Maximize2, MessageSquare, MessageSquareDot, Moon, PenTool, Printer, Save, Search,
  Settings, Sparkles, Square, Stamp, Strikethrough, Type, Underline, Wand2,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { openBlankDocumentDialog } from '@/core/document/blankDocumentTypes';
import type { ActiveTool } from '@/core/editor/types';
import type { OrganizeQuickAction } from '@/core/pdf-mutation/organizeWorkflowActions';
import { cleanupNativeAssets } from '@/core/document/cleanupNativeAssets';
import { requestRecoveryImport } from '@/core/document/recoveryImportRequest';
import { downloadCurrentAnnotationRecovery } from '@/core/document/fileSaveWorkflow';
import { useToastStore } from '@/core/toast/store';
import { isToolDisabled } from '@/core/tool-policy/disabledTools';
import { pdfEnggTools, pdfEnggLabels, type PdfEnggTool } from './EnggTools';

type CommandIcon = ComponentType<{ size?: number; className?: string }>;

export interface PaletteCommand {
  id: string;
  label: string;
  section: string;
  keywords: string;
  Icon: CommandIcon;
  run: () => void;
}

interface PaletteInputs {
  hasPdf: boolean;
  canDownloadRecovery: boolean;
  blankWriter: boolean;
  standaloneCad: boolean;
  canOpenAutomate: boolean;
  onOpenAutomate: () => void;
  onOpenMacroStudio: () => void;
  onToggleTheme: () => void;
  onFindDocument?: () => void;
  onOpenSettings?: () => void;
  onOpenCadDrawing?: () => void;
  onEnggTool?: (tool: PdfEnggTool) => void;
}

type GlobalAction =
  | [type: 'open' | 'save' | 'print' | 'help']
  | [type: 'tool', tool: ActiveTool | 'writer-rich-box']
  | [type: 'organize-action', action: OrganizeQuickAction];

const dispatch = (...[type, detail]: GlobalAction) => () => {
  document.dispatchEvent(new CustomEvent(`pdf-hub:${type}`, { detail }));
};

const annotationTools = [
  ['highlight', 'Highlight text', 'marker markup selection', Highlighter],
  ['underline', 'Underline text', 'markup', Underline],
  ['strikeout', 'Strike out text', 'strikethrough delete markup', Strikethrough],
  ['sticky-note', 'Add sticky note', 'annotation comment', MessageSquare],
  ['callout', 'Add callout', 'leader annotation', MessageSquareDot],
  ['textbox', 'Draw a text box', 'annotation text', Type],
  ['ink', 'Draw freehand ink', 'pen sketch pencil', PenTool],
  ['shape-rect', 'Draw rectangle', 'square shape', Square],
  ['shape-ellipse', 'Draw ellipse', 'circle oval shape', Circle],
  ['arrow', 'Draw arrow', 'line shape', ArrowUpRight],
  ['stamp', 'Add stamp', 'annotation mark', Stamp],
] as const satisfies readonly [ActiveTool, string, string, CommandIcon][];

const organizeTools = [
  ['bates', 'Bates numbering', 'page number stamp', Stamp],
  ['crop', 'Crop margins', 'trim whitespace pages', Crop],
  ['normalize', 'Normalize page size', 'resize uniform dimensions', Maximize2],
  ['collate', 'Collate with PDF', 'interleave alternate reverse duplex', GitMerge],
] as const satisfies readonly [OrganizeQuickAction, string, string, CommandIcon][];

const enggKeywords: Record<PdfEnggTool, string> = {
  canvas: 'PDF engineering drawing 2D 3D port geometry DXF',
  mto: 'material takeoff bill of materials BOM estimate quantity engineering table',
  ocr: 'recognize scanned image text extract selected area table engineering',
  chart: 'graph digitize points data CSV engineering plot',
};

export function createPaletteCommands(actions: PaletteInputs): PaletteCommand[] {
  const commands: PaletteCommand[] = [];
  const add = (id: string, label: string, section: string, keywords: string, Icon: CommandIcon, run: () => void) =>
    commands.push({ id, label, section, keywords, Icon, run });
  const pdf = actions.hasPdf && !actions.standaloneCad && !actions.blankWriter;
  const printable = pdf || actions.blankWriter;

  add('open', 'Open PDF', 'File', 'load document file browse', FolderOpen, dispatch('open'));
  add('new', 'New blank document', 'File', 'create PDF Writer Canvas', FilePlus2, () => openBlankDocumentDialog());
  if (pdf || actions.standaloneCad) add('save', 'Save', 'File', 'save changes editable', Save, dispatch('save'));
  if (actions.blankWriter) add('export-writer-pdf', 'Export Writer as PDF', 'Write', 'save download flattened', Save, dispatch('save'));
  if (printable) add('print', 'Print', 'File', 'paper printer', Printer, dispatch('print'));
  add('clean-assets', 'Clean unused assets', 'File', 'cleanup reclaim disk storage native clipboard resources', Eraser,
    () => { void cleanupNativeAssets(useToastStore.getState().addToast); });
  if (pdf) {
    add('import-recovery', 'Import recovery data', 'File', 'restore recover annotation JSON backup', Upload, requestRecoveryImport);
    if (actions.canDownloadRecovery) {
      add('download-recovery', 'Download recovery data', 'File', 'save recover annotation JSON backup', Download,
        () => { void downloadCurrentAnnotationRecovery(useToastStore.getState().addToast); });
    }
  }
  if (pdf && actions.onFindDocument) {
    add('find', 'Find in document', 'View', 'search PDF text occurrences pattern', Search, actions.onFindDocument);
  }
  if (actions.onOpenSettings) add('settings', 'Settings', 'View', 'preferences customize', Settings, actions.onOpenSettings);
  add('theme', 'Toggle light or dark theme', 'View', 'appearance dark mode moon sun', Moon, actions.onToggleTheme);
  add('help', 'Help and keyboard shortcuts', 'View', 'guide support', HelpCircle, dispatch('help'));

  if (actions.onOpenCadDrawing) add('open-cad', 'Open CAD drawing', 'Engg', 'import canvas project ZIP JSON', FolderOpen, actions.onOpenCadDrawing);
  const runEngg = actions.onEnggTool;
  if (pdf && runEngg) {
    for (const { id, Icon } of pdfEnggTools) {
      add(id, pdfEnggLabels[id], 'Engg', enggKeywords[id], Icon, () => runEngg(id));
    }
  }

  if (printable) add('rich-box', 'Add Writer rich-text box', 'Write', 'rich box textbox formatted insert', Type, dispatch('tool', 'writer-rich-box'));
  if (pdf) {
    for (const [id, label, keywords, Icon] of annotationTools) {
      if (!isToolDisabled(id)) add(id, label, 'Annotate & Draw', keywords, Icon, dispatch('tool', id));
    }
    for (const [id, label, keywords, Icon] of organizeTools) {
      add(id, label, 'Organize', keywords, Icon, dispatch('organize-action', id));
    }
  }

  if (actions.canOpenAutomate) {
    add('automate', 'Open Automate', 'Automate', 'workflow automation', Sparkles, actions.onOpenAutomate);
    add('macro-studio', 'Open Macro Studio', 'Automate', 'build workflow recipe', Wand2, actions.onOpenMacroStudio);
  }
  return commands;
}

function normalize(value: string) {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

export function searchPaletteCommands(commands: readonly PaletteCommand[], input: string): readonly PaletteCommand[] {
  const query = normalize(input);
  if (!query) return commands;
  const tokens = query.split(' ');
  return commands.flatMap((command) => {
    const label = normalize(command.label);
    const labelWords = label.split(' ');
    const words = normalize(`${command.section} ${command.keywords}`).split(' ');
    let score = label === query ? 100 : label.startsWith(query) ? 65 : label.includes(query) ? 45 : 0;
    for (const token of tokens) {
      if (labelWords.includes(token)) score += 8;
      else if (labelWords.some((word) => word.startsWith(token))) score += 5;
      else if (words.some((word) => word.startsWith(token))) score += 2;
      else return [];
    }
    return [{ command, score }];
  }).sort((left, right) => right.score - left.score).map(({ command }) => command);
}
