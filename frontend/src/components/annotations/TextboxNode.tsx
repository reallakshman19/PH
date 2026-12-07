import { readFillColor, readStrokeColor, readStrokeWidth, readAppearanceOpacity } from '../../core/annotations/readers';
import React from 'react';
import type { AnnotationNodeProps } from '../../core/annotations/types';
import { SelectionHandles } from './shared/SelectionHandles';
import { Lock } from 'lucide-react';
import { FreeTextPreview } from './shared/FreeTextPreview';
import { InlineTextEditor } from './shared/InlineTextEditor';

export const TextboxNode: React.FC<AnnotationNodeProps<'textbox'>> = ({
  previewOnly,
  annotation, rect, scale, isSelected, isEditing, editingValue,
  onSelect, onTransformStart, onDoubleClick, onCommitEdit, pageRotation = 0,
}) => {
  const isLocked = annotation.data?.locked === true;
  const sourcePageRotation = annotation.data.nativeCopySource
    ? (annotation.data.nativeAppearancePageRotation ?? pageRotation) : pageRotation;
  const contentRotation = sourcePageRotation + (annotation.data.nativeOrientationAdjustment ?? 0);
  const sideways = ((contentRotation % 180) + 180) % 180 === 90;
  const bodyWidth = sideways ? rect.height : rect.width;
  const bodyHeight = sideways ? rect.width : rect.height;
  const borderWidth = readStrokeWidth(annotation);
  const borderColor = readStrokeColor(annotation);
  const hasBorder = borderWidth > 0;
  const isTransparentBg = annotation.data?.backgroundColor === 'transparent';
  return (
    <div
      data-annotation-type={previewOnly ? undefined : 'textbox'}
      data-native-annotation-id={previewOnly ? undefined : annotation.data.nativeSourceRef ? annotation.id : undefined}
      data-native-source-ref={previewOnly ? undefined : annotation.data.nativeSourceRef}
      data-native-selected={previewOnly ? undefined : isSelected ? 'true' : 'false'}
      style={{
        position: 'absolute',
        left: rect.x + (rect.width - bodyWidth) / 2,
        top: rect.y + (rect.height - bodyHeight) / 2,
        width: bodyWidth,
        height: isEditing ? 'auto' : bodyHeight,
        minHeight: isEditing ? bodyHeight : undefined,
        opacity: readAppearanceOpacity(annotation),
        background: isEditing
          ? (isTransparentBg ? 'transparent' : readFillColor(annotation))
          : (isTransparentBg ? 'transparent' : readFillColor(annotation)),
        border: isEditing ? 'none' : (hasBorder ? `${borderWidth}px solid ${borderColor}` : 'none'),
        color: annotation.data?.textColor ?? '#0f172a',
        fontFamily: annotation.data?.fontFamily ?? 'Helvetica, Arial, sans-serif',
        fontSize: (annotation.data?.fontSize ?? 12) * scale,
        textAlign: annotation.data?.textAlign ?? 'left',
        fontWeight: annotation.data?.fontWeight ?? 'normal',
        fontStyle: annotation.data?.fontStyle ?? 'normal',
        pointerEvents: 'all',
        cursor: isLocked ? 'default' : (isEditing ? 'text' : (isSelected ? 'move' : 'pointer')),
        touchAction: 'none',
        userSelect: 'none',
        outline: (isSelected && !isEditing) ? '2px solid rgba(37, 99, 235, 0.18)' : 'none',
        transform: `rotate(${contentRotation + (annotation.data.rotation ?? 0)}deg)`,
        overflow: isEditing ? 'visible' : 'hidden',
        zIndex: isEditing ? 50 : undefined,
      }}
      onPointerDown={e => {
        onSelect(e);
        if (!isLocked) onTransformStart(e, 'move');
      }}
      onDoubleClick={() => !isLocked && onDoubleClick?.()}
    >
      {isLocked && <div className="absolute top-1 right-1 opacity-70"><Lock className="w-3.5 h-3.5" /></div>}
      {isEditing ? (
        <InlineTextEditor
          defaultValue={editingValue ?? ''}
            typography={annotation.data.nativeInterop?.richText || annotation.data.nativeAppearanceImported
              || (annotation.data.nativeSourceRef && !annotation.data.nativeAppearanceRef) ? 'protected' : 'standard'}
          style={{
            fontSize: annotation.data?.fontSize ?? 12,
            fontFamily: annotation.data?.fontFamily ?? 'Helvetica, Arial, sans-serif',
            fontWeight: annotation.data?.fontWeight ?? 'normal',
            fontStyle: annotation.data?.fontStyle ?? 'normal',
            textAlign: annotation.data?.textAlign ?? 'left',
            color: annotation.data?.textColor ?? '#0f172a',
            backgroundColor: isTransparentBg ? 'transparent' : readFillColor(annotation),
          }}
          bounds={{ width: bodyWidth, height: bodyHeight, y: rect.y }}
          scale={scale}
          rotation={contentRotation + (annotation.data.rotation ?? 0)}
          onCommit={(val, stylePatch) => (stylePatch !== undefined ? onCommitEdit?.(val, stylePatch) : onCommitEdit?.(val))}
          onCancel={() => onCommitEdit?.(editingValue ?? '')}
        />
      ) : (
        <FreeTextPreview
          className={hasBorder ? 'px-1 py-0.5 select-none' : 'p-0 select-none'}
          text={annotation.data?.text ?? ''}
          styleKey={`${bodyWidth}/${bodyHeight}/${scale}/${annotation.data?.fontSize}/${annotation.data?.fontWeight}/${annotation.data?.fontStyle}/${annotation.data?.fontFamily}`}
        />
      )}
      {isSelected && !isLocked && <SelectionHandles rect={rect} onTransformStart={onTransformStart} />}
    </div>
  );
};
