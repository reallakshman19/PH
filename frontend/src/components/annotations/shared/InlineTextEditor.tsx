import React, { useEffect, useRef, useState } from 'react';
import { normalizeCalloutTextRuns, normalizeFreeTextNewlines, type CalloutTextRun } from '@/core/annotations/calloutTextRuns';
import { FloatingFormatToolbar } from './FloatingFormatToolbar';
import { CalloutTextInput, CalloutTextSpans, type CalloutSelectionTypography, type CalloutTextInputHandle } from './CalloutTextInput';

export interface InlineTextEditorProps {
  defaultValue: string;
  style: {
    fontSize: number;
    fontFamily?: string;
    fontWeight?: string | number;
    fontStyle?: string;
    color?: string;
    backgroundColor?: string;
    textAlign?: 'left' | 'center' | 'right';
    opacity?: number;
  };
  bounds: { width: number; height: number; y?: number };
  scale: number;
  rotation?: number;
  allowToolbar?: boolean;
  typography?: 'standard' | 'protected';
  calloutRuns?: readonly CalloutTextRun[];
  onCommit: (text: string, stylePatch?: Record<string, unknown>) => void;
  onCancel: () => void;
  onChangeStyle?: (stylePatch: Record<string, unknown>) => void;
}

export const InlineTextEditor: React.FC<InlineTextEditorProps> = ({
  defaultValue,
  style,
  bounds,
  scale,
  rotation = 0,
  allowToolbar = true,
  typography,
  calloutRuns,
  onCommit,
  onCancel,
  onChangeStyle,
}) => {
  const normalizedInitial = normalizeFreeTextNewlines(defaultValue);
  const initialLines = normalizedInitial.split('\n').length || 1;
  const initialLineH = Math.max(16, Math.round(((typeof style.fontSize === 'number' ? style.fontSize : 12) * scale * 1.25)));
  const initialMinH = initialLines * initialLineH + 8;
  const initialH = Math.max(bounds.height, initialMinH);
  const initialW = Math.max(bounds.width, 120);

  const [body, setBody] = useState<{ text: string; runs?: readonly CalloutTextRun[] }>(
    () => ({ text: normalizedInitial, runs: calloutRuns }),
  );
  const [selectionTypography, setSelectionTypography] = useState<CalloutSelectionTypography>();
  const [stylePatch, setStylePatch] = useState<Record<string, unknown>>({});
  const [isUnrotated, setIsUnrotated] = useState(false);
  const [measuredHeight, setMeasuredHeight] = useState(initialH);
  const [measuredWidth, setMeasuredWidth] = useState(initialW);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const calloutInput = useRef<CalloutTextInputHandle>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const isComposingRef = useRef(false);

  // Merged live typography
  const liveFontSize = (typeof stylePatch.fontSize === 'number' ? stylePatch.fontSize : style.fontSize) || 12;
  const liveFontFamily = (stylePatch.fontFamily as string | undefined)
    ?? style.fontFamily ?? 'Helvetica, Arial, sans-serif';
  const liveFontWeight = stylePatch.fontWeight !== undefined ? (stylePatch.fontWeight as string | number) : (style.fontWeight ?? 'normal');
  const liveFontStyle = stylePatch.fontStyle !== undefined ? (stylePatch.fontStyle as string) : (style.fontStyle ?? 'normal');
  const liveColor = (stylePatch.textColor as string) || (stylePatch.color as string) || style.color || '#111827';
  const liveTextAlign = (stylePatch.textAlign as 'left' | 'center' | 'right') || style.textAlign || 'left';
  const liveBg = stylePatch.backgroundColor !== undefined ? (stylePatch.backgroundColor as string) : style.backgroundColor;
  const isTransparentBg = liveBg === 'transparent';

  // Dynamic non-clipping text expansion measurement
  useEffect(() => {
    if (measureRef.current) {
      const scrollH = measureRef.current.scrollHeight;
      const scrollW = measureRef.current.scrollWidth;
      const lineCount = body.text.split('\n').length || 1;
      const lineH = Math.max(16, Math.round(liveFontSize * scale * 1.25));
      const minTextH = lineCount * lineH + 8;
      setMeasuredHeight(Math.max(bounds.height, scrollH + 8, minTextH));
      setMeasuredWidth(Math.max(bounds.width, Math.min(scrollW + 16, Math.max(bounds.width, 420))));
    }
  }, [body, liveFontSize, liveFontFamily, liveFontWeight, liveFontStyle, bounds.width, bounds.height, scale]);

  // Initial caret focus to end of text
  useEffect(() => {
    const el = textareaRef.current;
    if (el) {
      el.focus();
      el.selectionStart = el.value.length;
      el.selectionEnd = el.value.length;
    }
  }, []);

  const handleUpdateStyle = (patch: Record<string, unknown>) => {
    const fontFamily = typeof patch.fontFamily === 'string' ? patch.fontFamily : undefined;
    const fontSize = typeof patch.fontSize === 'number' ? patch.fontSize : undefined;
    if (calloutInput.current && (fontFamily !== undefined || fontSize !== undefined)
      && calloutInput.current.applyTypography({ fontFamily, fontSize })) return;
    setStylePatch((prev) => ({ ...prev, ...patch }));
    onChangeStyle?.(patch);
    if ('fontFamily' in patch || 'fontSize' in patch) textareaRef.current?.focus();
  };

  const handleInsertSymbol = (symbol: string) => {
    if (calloutInput.current) {
      calloutInput.current.insertSymbol(symbol);
      return;
    }
    const el = textareaRef.current;
    if (!el) {
      setBody(({ text }) => ({ text: text + symbol }));
      return;
    }
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    const nextText = el.value.substring(0, start) + symbol + el.value.substring(end);
    setBody({ text: nextText });
    setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.selectionStart = start + symbol.length;
        textareaRef.current.selectionEnd = start + symbol.length;
      }
    }, 0);
  };

  const handleCommit = () => {
    const richBody = calloutInput.current?.read();
    const cleanText = normalizeFreeTextNewlines(richBody?.text ?? body.text);
    const patch = { ...stylePatch };
    if (richBody && JSON.stringify(richBody.runs) !== JSON.stringify(normalizeCalloutTextRuns(calloutRuns, normalizedInitial))) {
      patch.calloutTextRuns = richBody.runs;
    }
    if (Object.keys(patch).length > 0) {
      onCommit(cleanText, patch);
    } else {
      onCommit(cleanText);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingRef.current) return;

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleCommit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  };

  const handleBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    // If focus moved to floating toolbar or its popovers, do not commit yet
    if (containerRef.current && containerRef.current.contains(e.relatedTarget as Node)) {
      return;
    }
    handleCommit();
  };

  const effectiveRotation = isUnrotated ? 0 : rotation;
  const editorStyle: React.CSSProperties = {
    width: '100%',
    height: measuredHeight,
    boxSizing: 'border-box',
    resize: 'none',
    overflow: 'hidden',
    scrollbarWidth: 'none',
    border: 'none',
    outline: '1.5px solid #2563eb',
    outlineOffset: '0px',
    padding: '2px 4px',
    margin: 0,
    lineHeight: 1.25,
    fontSize: liveFontSize * scale,
    fontFamily: liveFontFamily,
    fontWeight: liveFontWeight,
    fontStyle: liveFontStyle,
    textAlign: liveTextAlign,
    color: liveColor,
    background: isTransparentBg ? 'rgba(255, 255, 255, 0.45)' : (liveBg ?? 'rgba(255, 255, 255, 0.95)'),
    backdropFilter: isTransparentBg ? 'blur(4px)' : 'blur(2px)',
    borderRadius: 2,
  };

  return (
    <div
      ref={containerRef}
      onBlur={handleBlur}
      onPointerDown={calloutRuns ? (e) => e.stopPropagation() : undefined}
      onDoubleClick={calloutRuns ? (e) => e.stopPropagation() : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && e.target !== textareaRef.current) {
          e.preventDefault();
          onCancel();
        }
      }}
      data-testid="inline-text-editor-container"
      className="absolute top-0 left-0 z-40"
      style={{
        width: measuredWidth,
        minHeight: measuredHeight,
        transformOrigin: 'top left',
        transform: effectiveRotation ? `rotate(${effectiveRotation}deg)` : undefined,
        pointerEvents: 'all',
      }}
    >
      {/* Off-screen measurement div for accurate font metrics & expansion */}
      <div
        ref={measureRef}
        aria-hidden="true"
        style={{
          position: 'absolute',
          visibility: 'hidden',
          top: 0,
          left: 0,
          width: bounds.width,
          fontSize: liveFontSize * scale,
          fontFamily: liveFontFamily,
          fontWeight: liveFontWeight,
          fontStyle: liveFontStyle,
          lineHeight: 1.15,
          padding: '1px 3px',
          boxSizing: 'border-box',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}
      >
        {body.runs?.length ? <CalloutTextSpans runs={body.runs} scale={scale} /> : (body.text || ' ')}
      </div>

      {/* Scoped scrollbar suppression for Windows Chromium chevrons */}
      <style>{`
        .inline-text-editor-textarea::-webkit-scrollbar {
          display: none !important;
          width: 0 !important;
          height: 0 !important;
        }
      `}</style>

      {/* Floating Formatting Mini-Toolbar */}
      {allowToolbar && (
        <FloatingFormatToolbar
          fontSize={selectionTypography?.fontSize ?? liveFontSize}
          fontFamily={selectionTypography?.fontFamily ?? liveFontFamily}
          fontFamilyMixed={selectionTypography?.fontFamily === null}
          fontSizeMixed={selectionTypography?.fontSize === null}
          typography={typography}
          fontWeight={liveFontWeight}
          fontStyle={liveFontStyle}
          textColor={liveColor}
          backgroundColor={liveBg}
          opacity={typeof stylePatch.opacity === 'number' ? (stylePatch.opacity as number) : (style.opacity ?? 1)}
          textAlign={liveTextAlign}
          rotation={rotation}
          isUnrotated={isUnrotated}
          placement={bounds.y !== undefined && bounds.y < 48 ? 'bottom' : 'top'}
          onToggleUnrotate={() => setIsUnrotated((prev) => !prev)}
          onUpdateStyle={handleUpdateStyle}
          onInsertSymbol={handleInsertSymbol}
          onCommit={handleCommit}
          onCancel={onCancel}
        />
      )}

      {calloutRuns ? (
        <CalloutTextInput
          ref={calloutInput}
          initialText={normalizedInitial}
          initialRuns={calloutRuns}
          fontFamily={liveFontFamily}
          fontSize={liveFontSize}
          scale={scale}
          style={editorStyle}
          onChange={setBody}
          onSelectionChange={setSelectionTypography}
          onCommit={handleCommit}
          onCancel={onCancel}
        />
      ) : (
        <textarea
          ref={textareaRef}
          autoFocus
          className="inline-text-editor-textarea"
          value={body.text}
          onChange={(e) => setBody({ text: normalizeFreeTextNewlines(e.target.value) })}
          onCompositionStart={() => { isComposingRef.current = true; }}
          onCompositionEnd={() => { isComposingRef.current = false; }}
          onKeyDown={handleKeyDown}
          style={editorStyle}
        />
      )}
    </div>
  );
};
