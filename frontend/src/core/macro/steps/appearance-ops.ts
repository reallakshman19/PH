import type { MacroStep } from '../types';
import { macroRegistry, type StepResult } from '../registry';
import { resolvePageSelector } from './page-ops';
import { readNativePdfAnnotations } from '@/core/pdf-annotations/nativeAnnotationReader';
import { writeNativePdfAnnotations } from '@/core/pdf-annotations/nativeAnnotationWriter';
import { planPropertyReplacements, readAppearanceRule } from '@/core/annotations/appearanceQueries';
import { prepareAppearanceData } from '@/core/annotations/appearance';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import type { PdfAnnotation } from '@/core/annotations/types';

macroRegistry.register<Extract<MacroStep, { op: 'replace_annotation_properties' }>>('replace_annotation_properties', async (step, ctx, state): Promise<StepResult> => {
  const signal = ctx.options?.abortSignal;
  throwIfAborted(signal, 'replace annotation properties');
  if (!Array.isArray(step.rules) || !step.rules.length) {
    return { status: 'error', message: 'Invalid appearance replacement rules.', sideEffects: [] };
  }
  const validRules = step.rules.flatMap(rule => { const parsed = readAppearanceRule(rule); return parsed ? [parsed] : []; });
  const invalidRules = step.rules.length - validRules.length;
  if (!validRules.length) return { status: 'warning', message: 'No usable appearance rules. Check the rule table.', sideEffects: [] };
  const pages = resolvePageSelector(step.selector, { pageCount: state.pageCount, selectedPages: state.selectedPages, currentPage: state.currentPage ?? ctx.currentPage });
  const original = state.workingBytes;
  const { annotations } = await readNativePdfAnnotations(original);
  const updates = planPropertyReplacements(annotations, { kind: 'pages', pages }, validRules);
  const byId = new Map(annotations.map(a => [a.id, a]));
  const targets = updates.flatMap(({ id, patch }) => {
    const item = byId.get(id);
    const data = item && prepareAppearanceData(item, patch);
    return item && data ? [{ ...item, data, updatedAt: ctx.now?.getTime() ?? Date.now() }] : [];
  });
  if (!targets.length) return { status: 'warning', message: 'No compatible annotations matched the rules.' + (invalidRules ? ' Invalid rules skipped: ' + invalidRules : ''), sideEffects: [] };

  // The macro operates on isolated PDF bytes, never on live workspace stores.
  // Reuse the writer and retain unsupported source artwork. On a known
  // appearance limitation, split the batch to isolate only the affected items.
  // Other failures remain real macro errors and never publish partial bytes.
  let bytes = original;
  let applied = 0;
  const omitted: string[] = [];
  async function write(batch: PdfAnnotation[]): Promise<void> {
    throwIfAborted(signal, 'replace annotation properties');
    try {
      const result = await writeNativePdfAnnotations(bytes, batch);
      throwIfAborted(signal, 'replace annotation properties');
      bytes = result.bytes;
      applied += batch.length;
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'UnsupportedNativeAppearanceEdit') throw error;
      if (batch.length === 1) { omitted.push(batch[0].id); return; }
      const middle = Math.floor(batch.length / 2);
      await write(batch.slice(0, middle));
      await write(batch.slice(middle));
    }
  }
  await write(targets);
  const message = `Changed ${applied} annotation(s); ${omitted.length} unsupported appearance(s) retained. ${invalidRules} invalid rule(s) skipped.`;
  return { status: omitted.length || invalidRules ? 'warning' : 'success', message,
    sideEffects: [...(applied ? [{ type: 'bytes_updated' as const, bytes }] : []), { type: 'log', message }] };
});
