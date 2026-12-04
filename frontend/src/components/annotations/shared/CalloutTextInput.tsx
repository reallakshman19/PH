import { useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react';
import { createEmptyHistoryState, registerHistory } from '@lexical/history';
import { registerRichText } from '@lexical/rich-text';
import { $getSelectionStyleValueForProperty, $patchStyleText, getCSSFromStyleObject } from '@lexical/selection';
import {
  $createLineBreakNode, $createParagraphNode, $createTextNode, $getRoot, $getSelection,
  $isElementNode, $isRangeSelection, $isTextNode, $setSelection,
  COMMAND_PRIORITY_HIGH, DROP_COMMAND, FORMAT_TEXT_COMMAND, PASTE_COMMAND, createEditor,
  getStyleObjectFromCSS, mergeRegister, type RangeSelection,
} from 'lexical';
import { isCalloutRunSize, normalizeCalloutTextRuns, normalizeFreeTextNewlines, type CalloutTextRun } from '@/core/annotations/calloutTextRuns';
import { FREE_TEXT_FONTS, freeTextFace } from '@/core/annotations/freeTextTypography';

interface Typography {
  fontFamily?: string;
  fontSize?: number;
}

export interface CalloutSelectionTypography {
  fontFamily: string | null;
  fontSize: number | null;
}

interface CalloutBody {
  text: string;
  runs?: CalloutTextRun[];
}

export interface CalloutTextInputHandle {
  read: () => CalloutBody;
  applyTypography: (patch: Typography) => boolean;
  insertSymbol: (symbol: string) => void;
}

export function CalloutTextSpans({ runs, scale }: { runs: readonly CalloutTextRun[]; scale: number }) {
  return runs.map((run, index) => (
    <span key={index} style={{
      fontFamily: run.face ? FREE_TEXT_FONTS[run.face].css : undefined,
      fontSize: run.fontSize !== undefined ? run.fontSize * scale : undefined,
    }}>{run.text}</span>
  ));
}

interface CalloutTextInputProps {
  ref: Ref<CalloutTextInputHandle>;
  initialText: string;
  initialRuns: readonly CalloutTextRun[];
  style: CSSProperties;
  scale: number;
  fontFamily: string;
  fontSize: number;
  onChange: (body: CalloutBody) => void;
  onSelectionChange: (typography: CalloutSelectionTypography | undefined) => void;
  onCommit: () => void;
  onCancel: () => void;
}

// The stored number is in PDF points. The CSS variable converts it to the
// current viewport scale without rewriting the editor state on zoom.
const sizeStyle = (size: number) => `calc(${size} * var(--pdfhub-callout-point))`;
function readSizeStyle(style?: string): number | undefined {
  const match = /^calc\(([\d.]+) \* var\(--pdfhub-callout-point\)\)$/.exec(style ?? '');
  const size = Number(match?.[1]);
  return isCalloutRunSize(size) ? size : undefined;
}

function $readBody(): CalloutBody {
  const runs: CalloutTextRun[] = [];
  for (const [index, block] of $getRoot().getChildren().entries()) {
    if (index) runs.push({ text: '\n' });
    if (!$isElementNode(block)) continue;
    for (const node of block.getChildren()) {
      const css = $isTextNode(node) ? getStyleObjectFromCSS(node.getStyle()) : {};
      runs.push({
        text: node.getTextContent(),
        face: css['font-family'] ? freeTextFace(css['font-family']) : undefined,
        fontSize: readSizeStyle(css['font-size']),
      });
    }
  }
  const text = runs.map((run) => run.text).join('');
  return { text, runs: normalizeCalloutTextRuns(runs, text) };
}

function $readRangeTypography(selection: RangeSelection, fontFamily: string, fontSize: number): CalloutSelectionTypography {
  const baseFamily = FREE_TEXT_FONTS[freeTextFace(fontFamily)].css;
  const family = $getSelectionStyleValueForProperty(selection, 'font-family', baseFamily);
  // Imported base styles can have sizes outside the editable run range.
  const size = $getSelectionStyleValueForProperty(selection, 'font-size', sizeStyle(fontSize));
  return { fontFamily: family || null, fontSize: size ? readSizeStyle(size) ?? fontSize : null };
}

export function CalloutTextInput({
  ref, initialText, initialRuns, style, scale, fontFamily, fontSize,
  onChange, onSelectionChange, onCommit, onCancel,
}: CalloutTextInputProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const initial = useRef({ text: initialText, runs: initialRuns });
  const lastRange = useRef<RangeSelection | null>(null);
  const callbacks = useRef({ fontFamily, fontSize, onChange, onSelectionChange });
  const [editor] = useState(() => createEditor({ namespace: 'PdfHubCallout' }));

  useLayoutEffect(() => {
    callbacks.current = { fontFamily, fontSize, onChange, onSelectionChange };
  }, [fontFamily, fontSize, onChange, onSelectionChange]);

  useLayoutEffect(() => {
    const removeListeners = mergeRegister(
      registerRichText(editor),
      registerHistory(editor, createEmptyHistoryState(), 350),
      editor.registerCommand(PASTE_COMMAND, (event) => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !('clipboardData' in event)) return false;
        event.preventDefault();
        selection.insertRawText(normalizeFreeTextNewlines(event.clipboardData?.getData('text/plain') ?? ''));
        return true;
      }, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(DROP_COMMAND, (event) => {
        event.preventDefault();
        return true;
      }, COMMAND_PRIORITY_HIGH),
      // Bold and italic remain callout-wide. The document model persists
      // font family and size as the two selection-level properties.
      editor.registerCommand(FORMAT_TEXT_COMMAND, () => true, COMMAND_PRIORITY_HIGH),
      editor.registerUpdateListener(({ editorState, dirtyElements, dirtyLeaves }) => {
        editorState.read(() => {
          const current = callbacks.current;
          const selection = $getSelection();
          if ($isRangeSelection(selection) && document.activeElement === rootRef.current) {
            lastRange.current = selection.clone();
            current.onSelectionChange(selection.isCollapsed()
              ? undefined : $readRangeTypography(selection, current.fontFamily, current.fontSize));
          }
          if (dirtyElements.size || dirtyLeaves.size) current.onChange($readBody());
        });
      }),
    );
    editor.setRootElement(rootRef.current);
    editor.update(() => {
      const paragraph = $createParagraphNode();
      const runs: readonly CalloutTextRun[] = initial.current.runs.length ? initial.current.runs : [{ text: initial.current.text }];
      for (const run of runs) {
        for (const [index, text] of normalizeFreeTextNewlines(run.text).split('\n').entries()) {
          if (index) paragraph.append($createLineBreakNode());
          if (text) {
            const css: Record<string, string> = {};
            if (run.face) css['font-family'] = FREE_TEXT_FONTS[run.face].css;
            if (run.fontSize) css['font-size'] = sizeStyle(run.fontSize);
            paragraph.append($createTextNode(text).setStyle(getCSSFromStyleObject(css)));
          }
        }
      }
      $getRoot().clear().append(paragraph);
    }, { discrete: true });
    editor.focus();
    return () => {
      removeListeners();
      editor.setRootElement(null);
    };
  }, [editor]);

  useImperativeHandle(ref, () => ({
    read: () => editor.read($readBody),
    applyTypography: (patch) => {
      const inherited = { ...callbacks.current, ...patch };
      let appliedToRange = false;
      editor.update(() => {
        if (document.activeElement !== rootRef.current && lastRange.current) {
          $setSelection(lastRange.current.clone());
        }
        const selection = $getSelection();
        const range = $isRangeSelection(selection) ? selection : null;
        const selectedText = range?.getTextContent();
        appliedToRange = Boolean(selectedText && selectedText !== $getRoot().getTextContent());
        const cssPatch: Record<string, string | null> = {};
        if (patch.fontFamily !== undefined) cssPatch['font-family'] = appliedToRange ? patch.fontFamily : null;
        if (patch.fontSize !== undefined) cssPatch['font-size'] = appliedToRange ? sizeStyle(patch.fontSize) : null;
        if (range && appliedToRange) {
          $patchStyleText(range, cssPatch);
        } else {
          for (const node of $getRoot().getAllTextNodes()) {
            const css = { ...getStyleObjectFromCSS(node.getStyle()) };
            for (const property of Object.keys(cssPatch)) delete css[property];
            node.setStyle(getCSSFromStyleObject(css));
          }
          // Reset the erased attributes from the caret's next insertion too.
          if (range?.isCollapsed()) $patchStyleText(range, cssPatch);
        }
      }, { discrete: true });
      editor.focus();
      editor.read(() => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return;
        lastRange.current = selection.clone();
        callbacks.current.onSelectionChange(selection.isCollapsed() ? undefined
          : $readRangeTypography(selection, inherited.fontFamily, inherited.fontSize));
      });
      return appliedToRange;
    },
    insertSymbol: (symbol) => {
      editor.update(() => {
        if (document.activeElement !== rootRef.current && lastRange.current) {
          $setSelection(lastRange.current.clone());
        }
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.insertText(symbol);
      }, { discrete: true });
      editor.focus();
    },
  }), [editor]);

  return (
    <div
      ref={rootRef}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label="Callout text"
      aria-multiline="true"
      style={{ ...style, '--pdfhub-callout-point': `${scale}px`, whiteSpace: 'pre-wrap', overflowWrap: 'break-word', userSelect: 'text' } as CSSProperties}
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.isComposing || editor.isComposing()) return;
        if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
          event.preventDefault();
          event.stopPropagation();
          if (event.key === 'Escape') onCancel();
          else onCommit();
        }
      }}
    />
  );
}
