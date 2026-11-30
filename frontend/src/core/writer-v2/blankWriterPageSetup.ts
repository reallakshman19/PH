import { createWriterPageSetup } from './writerDocumentMode';
import { getDefaultPageTemplateOptions } from './templates/pageTemplates';
import type { WriterPagePreset, WriterPageSetupV2, WriterPageTemplateKind } from './types';

export function resolveDialogPageSetup(input: {
  preset: WriterPagePreset;
  orientation: 'portrait' | 'landscape';
  marginPreset: 'normal' | 'narrow' | 'custom';
  customWidth: number;
  customHeight: number;
  customMargin: number;
  templateKind?: WriterPageTemplateKind;
  templateSpacing?: number;
}): WriterPageSetupV2 {
  const base = input.preset === 'Custom'
    ? createWriterPageSetup('Custom', {
        width: input.customWidth,
        height: input.customHeight,
      })
    : createWriterPageSetup(input.preset);

  const portraitWidth = Math.min(base.width, base.height);
  const portraitHeight = Math.max(base.width, base.height);
  const width = input.orientation === 'landscape' ? portraitHeight : portraitWidth;
  const height = input.orientation === 'landscape' ? portraitWidth : portraitHeight;

  const margin = input.marginPreset === 'narrow'
    ? 36
    : input.marginPreset === 'custom'
      ? input.customMargin
      : 72;

  const pageTemplate = input.templateKind && input.templateKind !== 'blank'
    ? {
        ...getDefaultPageTemplateOptions(input.templateKind),
        ...(typeof input.templateSpacing === 'number' && input.templateSpacing > 0
          ? { spacing: input.templateSpacing }
          : {}),
      }
    : { kind: 'blank' as const };

  return createWriterPageSetup(input.preset, {
    width,
    height,
    marginTop: margin,
    marginRight: margin,
    marginBottom: margin,
    marginLeft: margin,
    backgroundColor: '#ffffff',
    pageTemplate,
  });
}
