import React, { useState } from 'react';
import {
  FREE_TEXT_FONTS, freeTextFace, type FreeTextFace,
  MIN_FREE_TEXT_FONT_SIZE, MAX_FREE_TEXT_FONT_SIZE,
} from '@/core/annotations/freeTextTypography';
import {
  Bold,
  Italic,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Check,
  X,
  RotateCw,
  Palette,
} from 'lucide-react';

export interface FloatingFormatToolbarProps {
  fontSize: number;
  fontFamily?: string;
  fontSizeMixed?: boolean;
  fontFamilyMixed?: boolean;
  typography?: 'standard' | 'protected';
  fontWeight?: string | number;
  fontStyle?: string;
  textColor?: string;
  backgroundColor?: string;
  opacity?: number;
  textAlign?: 'left' | 'center' | 'right';
  rotation?: number;
  isUnrotated?: boolean;
  placement?: 'top' | 'bottom';
  onToggleUnrotate?: () => void;
  onUpdateStyle: (patch: Record<string, unknown>) => void;
  onInsertSymbol: (symbol: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}

const CAD_SYMBOLS = [
  { label: 'Ø', name: 'Diameter' },
  { label: '°', name: 'Degree' },
  { label: '±', name: 'Plus/Minus' },
  { label: '℄', name: 'Centerline' },
  { label: 'Δ', name: 'Delta' },
  { label: 'µ', name: 'Micro' },
  { label: 'Ω', name: 'Ohm' },
  { label: '²', name: 'Squared' },
  { label: '³', name: 'Cubed' },
  { label: '≤', name: 'Less or equal' },
  { label: '≥', name: 'Greater or equal' },
  { label: '≈', name: 'Approx' },
  { label: '≠', name: 'Not equal' },
];

const QUICK_COLORS = [
  '#111827', // Black / Dark Slate
  '#dc2626', // Red
  '#2563eb', // Blue
  '#16a34a', // Green
  '#d97706', // Amber
  '#7c3aed', // Purple
  '#ffffff', // White
];

const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 32];

export const FloatingFormatToolbar: React.FC<FloatingFormatToolbarProps> = ({
  fontSize,
  fontFamily,
  fontSizeMixed,
  fontFamilyMixed,
  typography,
  fontWeight = 'normal',
  fontStyle = 'normal',
  textColor = '#111827',
  backgroundColor,
  opacity = 1,
  textAlign = 'left',
  rotation = 0,
  isUnrotated = false,
  placement = 'top',
  onToggleUnrotate,
  onUpdateStyle,
  onInsertSymbol,
  onCommit,
  onCancel,
}) => {
  const [showSymbols, setShowSymbols] = useState(false);
  const [showColorPicker, setShowColorPicker] = useState(false);

  const [customSize, setCustomSize] = useState<string | null>(null);
  const activeSizes = FONT_SIZES.includes(fontSize) ? FONT_SIZES
    : [...FONT_SIZES, fontSize].sort((a, b) => a - b);
  const size = Number(customSize);
  const validSize = customSize !== null && /^(?:\d+\.?\d{0,2}|\.\d{1,2})$/.test(customSize)
    && size >= MIN_FREE_TEXT_FONT_SIZE && size <= MAX_FREE_TEXT_FONT_SIZE;
  const applyCustomSize = () => {
    if (!validSize) return;
    onUpdateStyle({ fontSize: size });
    setCustomSize(null);
  };

  const isBold = fontWeight === 'bold' || fontWeight === 700 || fontWeight === '700';
  const isItalic = fontStyle === 'italic';
  const isTransparentBg = backgroundColor === 'transparent';
  const hasRotation = rotation % 360 !== 0;

  const positionClass = placement === 'bottom'
    ? 'absolute top-full mt-2 left-0 z-50'
    : 'absolute -top-11 left-0 z-50';

  return (
    <div
      data-testid="floating-format-toolbar"
      className={`${positionClass} flex items-center gap-1 p-1 rounded-lg bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-800 shadow-xl text-slate-800 dark:text-slate-200 select-none pointer-events-auto`}
      style={{ transform: placement === 'bottom' ? 'none' : 'translateY(-4px)' }}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        // Prevent clicking toolbar items from stealing focus / blurring the textarea
        // Native form controls need mouse focus; ordinary toolbar buttons must
        // keep the textarea selection for symbol insertion.
        if (!(e.target instanceof Element && e.target.closest('select, input'))) e.preventDefault();
        e.stopPropagation();
      }}
    >
      {typography === 'standard' && (
        <select
          aria-label="Font Family"
          title="Font Family"
          value={fontFamilyMixed ? '' : freeTextFace(fontFamily)}
          onChange={(e) => onUpdateStyle({ fontFamily: FREE_TEXT_FONTS[e.target.value as FreeTextFace].css })}
          className="h-6 max-w-32 px-1 text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
        >
          {fontFamilyMixed && <option value="" disabled>Mixed fonts</option>}
          {Object.entries(FREE_TEXT_FONTS).map(([key, font]) => (
            <option key={key} value={key}>{font.label}</option>
          ))}
        </select>
      )}
      {typography === 'protected' ? (
        <span className="px-1 whitespace-nowrap text-xs" title="Imported PDF artwork: original typography is preserved">
          {fontSize} pt · original
        </span>
      ) : (
        <div className="relative">
          <select
            value={fontSizeMixed ? '' : fontSize}
            onChange={(e) => {
              if (e.target.value === 'custom') setCustomSize(String(fontSize));
              else {
                setCustomSize(null);
                onUpdateStyle({ fontSize: Number(e.target.value) });
              }
            }}
            className="h-6 px-1 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
            aria-label="Font Size"
            title="Font Size"
          >
            {fontSizeMixed && <option value="" disabled>Mixed sizes</option>}
            {activeSizes.map((preset) => (
              <option key={preset} value={preset}>{preset}pt</option>
            ))}
            {typography === 'standard' && <option value="custom">Custom…</option>}
          </select>
          {customSize !== null && (
            <div className="absolute top-8 left-0 z-50 flex items-center gap-2 rounded border border-slate-200 bg-white p-2 shadow-lg dark:border-slate-700 dark:bg-slate-900">
              <input
                autoFocus
                aria-label="Custom font size in points"
                aria-invalid={!validSize}
                title="6–144 pt (up to two decimal places)"
                inputMode="decimal"
                value={customSize}
                onChange={(e) => setCustomSize(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    applyCustomSize();
                  }
                }}
                className="w-16 rounded border px-1 text-xs dark:bg-slate-800"
              />
              <button type="button" disabled={!validSize} onClick={applyCustomSize}
                className="rounded bg-blue-600 px-2 py-1 text-xs text-white disabled:opacity-40">
                Apply
              </button>
            </div>
          )}
        </div>
      )}

      {/* Bold Toggle */}
      <button
        type="button"
        title="Bold"
        disabled={typography === 'protected' || undefined}
        onClick={() => onUpdateStyle({ fontWeight: isBold ? 'normal' : 'bold' })}
        className={`w-6 h-6 flex items-center justify-center rounded transition-colors ${
          isBold
            ? 'bg-blue-600 text-white'
            : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
        }`}
      >
        <Bold className="w-3.5 h-3.5" />
      </button>

      {/* Italic Toggle */}
      <button
        type="button"
        title="Italic"
        disabled={typography === 'protected' || undefined}
        onClick={() => onUpdateStyle({ fontStyle: isItalic ? 'normal' : 'italic' })}
        className={`w-6 h-6 flex items-center justify-center rounded transition-colors ${
          isItalic
            ? 'bg-blue-600 text-white'
            : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
        }`}
      >
        <Italic className="w-3.5 h-3.5" />
      </button>

      <div className="w-[1px] h-4 bg-slate-200 dark:bg-slate-700 mx-0.5" />

      {/* Alignment Buttons */}
      <div className="flex items-center rounded border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800/60">
        <button
          type="button"
          title="Align Left"
          onClick={() => onUpdateStyle({ textAlign: 'left' })}
          className={`w-5 h-5 flex items-center justify-center rounded ${
            textAlign === 'left' ? 'bg-white dark:bg-slate-700 shadow-xs text-blue-600' : 'text-slate-500'
          }`}
        >
          <AlignLeft className="w-3 h-3" />
        </button>
        <button
          type="button"
          title="Align Center"
          onClick={() => onUpdateStyle({ textAlign: 'center' })}
          className={`w-5 h-5 flex items-center justify-center rounded ${
            textAlign === 'center' ? 'bg-white dark:bg-slate-700 shadow-xs text-blue-600' : 'text-slate-500'
          }`}
        >
          <AlignCenter className="w-3 h-3" />
        </button>
        <button
          type="button"
          title="Align Right"
          onClick={() => onUpdateStyle({ textAlign: 'right' })}
          className={`w-5 h-5 flex items-center justify-center rounded ${
            textAlign === 'right' ? 'bg-white dark:bg-slate-700 shadow-xs text-blue-600' : 'text-slate-500'
          }`}
        >
          <AlignRight className="w-3 h-3" />
        </button>
      </div>

      <div className="w-[1px] h-4 bg-slate-200 dark:bg-slate-700 mx-0.5" />

      {/* Color Palette Popover Button */}
      <div className="relative">
        <button
          type="button"
          title="Text & Background Color"
          onClick={() => {
            setShowColorPicker(!showColorPicker);
            setShowSymbols(false);
          }}
          className={`w-6 h-6 flex items-center justify-center rounded transition-colors ${
            showColorPicker
              ? 'bg-slate-200 dark:bg-slate-700'
              : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
          }`}
        >
          <Palette className="w-3.5 h-3.5" style={{ color: textColor }} />
        </button>

        {showColorPicker && (
          <div
            className="absolute top-8 left-0 z-50 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col gap-2 min-w-[150px]"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div>
              <span className="block text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-1">
                Text Color
              </span>
              <div className="flex items-center gap-1.5">
                {QUICK_COLORS.map((col) => (
                  <button
                    key={col}
                    type="button"
                    style={{ backgroundColor: col }}
                    onClick={() => {
                      onUpdateStyle({ textColor: col });
                      setShowColorPicker(false);
                    }}
                    className={`w-5 h-5 rounded-full border ${
                      textColor.toLowerCase() === col.toLowerCase()
                        ? 'ring-2 ring-blue-500 ring-offset-1'
                        : 'border-slate-300 dark:border-slate-600'
                    }`}
                  />
                ))}
              </div>
            </div>

            <div className="pt-1 border-t border-slate-100 dark:border-slate-800">
              <span className="block text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-1">
                Background Fill
              </span>
              <div className="grid grid-cols-3 gap-1 mb-1.5">
                <button
                  type="button"
                  title="Opaque 100% background"
                  onClick={() => {
                    onUpdateStyle({ backgroundColor: isTransparentBg ? '#ffffff' : (backgroundColor ?? '#ffffff'), opacity: 1 });
                    setShowColorPicker(false);
                  }}
                  className={`py-1 text-[10px] font-medium rounded border transition-colors ${
                    !isTransparentBg && opacity >= 0.8
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200'
                  }`}
                >
                  Solid
                </button>
                <button
                  type="button"
                  title="Translucent 50% background wash"
                  onClick={() => {
                    onUpdateStyle({ backgroundColor: isTransparentBg ? '#ffffff' : (backgroundColor ?? '#ffffff'), opacity: 0.5 });
                    setShowColorPicker(false);
                  }}
                  className={`py-1 text-[10px] font-medium rounded border transition-colors ${
                    !isTransparentBg && opacity < 0.8
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200'
                  }`}
                >
                  Translucent
                </button>
                <button
                  type="button"
                  title="Completely transparent (no background)"
                  onClick={() => {
                    onUpdateStyle({ backgroundColor: 'transparent' });
                    setShowColorPicker(false);
                  }}
                  className={`py-1 text-[10px] font-medium rounded border transition-colors ${
                    isTransparentBg
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200'
                  }`}
                >
                  No BG
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* CAD Symbols Palette Popover */}
      <div className="relative">
        <button
          type="button"
          title="Insert Engineering Symbol (Ø, ±, °, ℄, Δ)"
          onClick={() => {
            setShowSymbols(!showSymbols);
            setShowColorPicker(false);
          }}
          className={`h-6 px-1.5 flex items-center justify-center font-bold text-xs rounded transition-colors ${
            showSymbols
              ? 'bg-blue-600 text-white'
              : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
          }`}
        >
          Ø±
        </button>

        {showSymbols && (
          <div
            className="absolute top-8 left-0 z-50 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl grid grid-cols-4 gap-1 min-w-[140px]"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {CAD_SYMBOLS.map((sym) => (
              <button
                key={sym.label}
                type="button"
                title={sym.name}
                onClick={() => {
                  onInsertSymbol(sym.label);
                  setShowSymbols(false);
                }}
                className="w-7 h-7 flex items-center justify-center text-xs font-semibold rounded hover:bg-blue-50 dark:hover:bg-blue-950/40 hover:text-blue-600 transition-colors border border-transparent hover:border-blue-200"
              >
                {sym.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Unrotate for Horizontal Typing Button (Only if rotated) */}
      {hasRotation && onToggleUnrotate && (
        <button
          type="button"
          title={isUnrotated ? 'Restore Annotation Rotation' : 'Unrotate for Horizontal Typing'}
          onClick={onToggleUnrotate}
          className={`h-6 px-1.5 flex items-center gap-1 rounded text-[11px] font-medium transition-colors ${
            isUnrotated
              ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-300'
              : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
          }`}
        >
          <RotateCw className="w-3 h-3" />
          <span>{isUnrotated ? 'Unrotated' : 'Level'}</span>
        </button>
      )}

      <div className="w-[1px] h-4 bg-slate-200 dark:bg-slate-700 mx-0.5" />

      {/* Commit (Save) */}
      <button
        type="button"
        title="Commit (Enter)"
        onClick={onCommit}
        className="w-6 h-6 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
      >
        <Check className="w-3.5 h-3.5" />
      </button>

      {/* Cancel */}
      <button
        type="button"
        title="Cancel (Escape)"
        onClick={onCancel}
        className="w-6 h-6 flex items-center justify-center rounded hover:bg-red-50 dark:hover:bg-red-950/40 text-slate-400 hover:text-red-600 transition-colors"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
