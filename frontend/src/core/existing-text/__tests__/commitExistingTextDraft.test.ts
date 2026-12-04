import { beforeEach, expect, it, vi } from 'vitest';
import type { ExistingTextUiCapability, ExistingTextUiEvaluationInput } from '@/adapters/pdf-text/PdfLibExistingTextUiEvaluation';
import { buildExistingTextSpan, createExistingTextEditIntent } from '../model';
import { commitExistingTextDraft } from '../commitExistingTextDraft';

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  execute: vi.fn(),
  save: vi.fn(),
  assertOwner: vi.fn(),
  owner: {
    session: {
      documentKey: 'revision',
      pageGraph: { pages: [{ pageId: 'page', width: 612, height: 792 }] },
    },
  },
}));

vi.mock('@/adapters/pdf-text/existingTextAnalysisClient', () => ({ checkExistingTextCapability: mocks.check }));
vi.mock('@/core/commands/bus', () => ({ commandBus: { execute: mocks.execute } }));
vi.mock('@/core/session/mutationOwner', () => ({
  captureDocumentMutationOwner: () => mocks.owner,
  assertDocumentMutationOwner: mocks.assertOwner,
}));
vi.mock('@/core/writer-v2/writerV2Store', () => ({
  useWriterV2Store: { getState: () => ({ dispatchWriterCommandDurableLatest: mocks.save }) },
}));

const span = buildExistingTextSpan({ pageId: 'page', pageIndex: 0, revisionId: 'revision' }, {
  sourceIndex: 0, text: 'source words', width: 70, height: 12, transform: [12, 0, 0, 12, 30, 250],
  fontName: 'Helvetica', direction: 'ltr', hasEol: false,
});

function input(overrides: Partial<ExistingTextUiEvaluationInput> = {}): ExistingTextUiEvaluationInput {
  return { pdfBytes: new Uint8Array([42]), currentRevisionId: 'revision', span, replacementText: 'live edit', ...overrides };
}

function native(replacement: string) {
  return {
    status: 'native',
    intent: createExistingTextEditIntent(span, replacement),
    provenance: { operator: 'Tj' },
  } as ExistingTextUiCapability;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.save.mockImplementation(async factory => {
    const command = factory({ currentDocumentFingerprint: 'revision', elements: [] });
    expect(command).toMatchObject({ type: 'ADD_WRITER_ELEMENT', element: { pageId: 'page' } });
    return { changed: true };
  });
});

it('rechecks a previous preview instead of writing its stale replacement', async () => {
  const draft = input();
  mocks.check.mockResolvedValue(native(draft.replacementText));
  mocks.execute.mockResolvedValue({ success: true, message: 'Native edit saved.' });
  await expect(commitExistingTextDraft(draft, native('stale replacement'))).resolves.toMatchObject({ strategy: 'native' });
  expect(mocks.check).toHaveBeenCalledWith(draft);
  expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    command: expect.objectContaining({
      type: 'REPLACE_EXISTING_TEXT',
      payload: expect.objectContaining({ intent: expect.objectContaining({ replacementText: 'live edit' }) }),
    }),
  }));
});

it('preserves a correction even when the source-layout command throws', async () => {
  mocks.check.mockResolvedValue({ status: 'unavailable', reasons: ['Source not located by the direct strategy.'] });
  mocks.execute.mockRejectedValue(new Error('Source layout has unresolvable positioning.'));
  await expect(commitExistingTextDraft(input())).resolves.toMatchObject({
    strategy: 'editable-correction', message: expect.stringContaining('visible and searchable'),
  });
  expect(mocks.save).toHaveBeenCalledTimes(1);
});

it('does not write if the document changes during analysis', async () => {
  mocks.check.mockImplementation(async () => {
    mocks.assertOwner.mockImplementation(() => { throw new Error('Document changed'); });
    return native('live edit');
  });
  await expect(commitExistingTextDraft(input())).rejects.toThrow('Document changed');
  expect(mocks.execute).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});

it('forwards cancellation to mutation and does not write a fallback if cancelled', async () => {
  const controller = new AbortController();
  mocks.execute.mockImplementation(async () => {
    controller.abort();
    return { success: false, error: { code: 'CANCELLED', message: 'Cancelled' } };
  });
  await expect(commitExistingTextDraft(input({ signal: controller.signal }), native('live edit')))
    .rejects.toThrow('Cancelled');
  expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ signal: controller.signal }));
  expect(mocks.save).not.toHaveBeenCalled();
});
