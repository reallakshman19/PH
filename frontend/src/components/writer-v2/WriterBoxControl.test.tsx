import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useSessionStore } from '@/core/session/store';
import { useActiveEditorStore } from '@/core/writer-v2/activeEditorStore';
import { useRichEditorCommandQueue } from '@/core/writer-v2/richEditorCommandQueue';
import { createMemoryWriterPersistence, createWriterDocumentRecord } from '@/core/writer-v2/persistence/indexedDbWriterStore';
import { resetWriterPersistenceAdapterForTests, setWriterPersistenceAdapterForTests } from '@/core/writer-v2/persistence/writerPersistenceRuntime';
import { createRichTextBoxElement } from '@/core/writer-v2/writerElementFactory';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { WriterBoxControl } from './WriterBoxControl';

const store = useWriterV2Store.getState;
const button = (name: string) => screen.getByRole('button', { name });
async function openPdf() {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  useSessionStore.getState().openDocument({
    documentKey: 'doc-1', fileName: 'sample.pdf', bytes: await pdf.save(), pageCount: 1,
  });
}
function selectExisting() {
  const box = createRichTextBoxElement({
    documentFingerprint: 'doc-1', pageIndex: 0,
    rect: { x: 10, y: 20, width: 160, height: 90 }, text: 'Existing box',
  });
  store().hydrateWriterSession({ documentFingerprint: 'doc-1', elements: [box] });
  store().dispatchWriterCommand({ type: 'SET_ACTIVE_WRITER_ELEMENT', id: box.id });
  return box;
}

describe('Writer Box split control', () => {
  beforeEach(() => {
    useActiveEditorStore.getState().setActiveEditor(null);
    store().clearWriterV2();
    useSessionStore.getState().clearDocument();
    setWriterPersistenceAdapterForTests(createMemoryWriterPersistence());
  });

  afterEach(resetWriterPersistenceAdapterForTests);

  it('does not offer creation without an open document', () => {
    render(<WriterBoxControl />);
    expect(button('New Writer Box')).toBeDisabled();
    expect(button('Writer Box options')).toBeDisabled();
    expect(button('Style & Fit')).toBeDisabled();
  });

  it('creates one empty box without a queued table, and indicates editor loading', async () => {
    await openPdf();
    render(<WriterBoxControl />);
    fireEvent.click(button('New Writer Box'));
    await waitFor(() => expect(store().editingId).toBe(store().elements[0]?.id));
    expect(store().elements).toHaveLength(1);
    expect(store().elements[0].plainText ?? '').toBe('');
    expect(useRichEditorCommandQueue.getState().pending).toHaveLength(0);
    expect(button('Opening editor')).toBeDisabled();
  });

  it('edits the selected box without altering its content or queuing a table', async () => {
    await openPdf();
    const existing = selectExisting();
    render(<WriterBoxControl />);
    fireEvent.click(button('Edit selected box'));
    await waitFor(() => expect(store().editingId).toBe(existing.id));
    expect(store().elements).toEqual([existing]);
    expect(useRichEditorCommandQueue.getState().pending).toHaveLength(0);
  });

  it('does not create a box merely by opening options and restores Escape focus', async () => {
    await openPdf();
    render(<WriterBoxControl />);
    fireEvent.click(button('Writer Box options'));
    expect(button('New starter box with table')).toBeVisible();
    expect(screen.queryByText(/Select a Writer box/)).not.toBeInTheDocument();
    const trigger = button('Style & Fit');
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Style & Fit' });
    expect(screen.queryByRole('dialog', { name: 'Writer Box options' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New starter box with table' })).not.toBeInTheDocument();
    expect(dialog.parentElement).toBe(document.body);
    expect(screen.getByText('Select a Writer box to change its style or size.')).toBeVisible();
    expect(screen.queryByLabelText('Writer box style preset')).not.toBeInTheDocument();
    expect(store().elements).toHaveLength(0);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(dialog).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('applies style and exposes fit for the selected box without entering edit', async () => {
    await openPdf();
    const existing = selectExisting();
    render(<WriterBoxControl />);
    fireEvent.click(button('Style & Fit'));
    expect(button('Fit content height')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Writer box style preset'), { target: { value: 'engineeringNote' } });
    await waitFor(() => expect(store().elements[0].style.backgroundColor).toBe('#eff6ff'));
    fireEvent.change(screen.getByLabelText('Writer box padding'), { target: { value: '18' } });
    await waitFor(() => expect(store().elements[0].style.padding).toBe(18));
    expect(store().editingId).toBeNull();
    expect(store().elements.map(box => box.id)).toEqual([existing.id]);
  });

  it('creates a separate starter and queues the 3×3 table only for it', async () => {
    await openPdf();
    const existing = selectExisting();
    render(<WriterBoxControl />);
    fireEvent.click(button('Writer Box options'));
    fireEvent.click(button('New starter box with table'));
    await waitFor(() => expect(useRichEditorCommandQueue.getState().pending).toHaveLength(1));
    const [original, starter] = store().elements;
    expect(original).toEqual(existing);
    expect(starter.plainText).toContain('Document Heading');
    expect(store().editingId).toBe(starter.id);
    expect(useRichEditorCommandQueue.getState().pending[0].command).toEqual({ type: 'insertTable', rows: 3, cols: 3 });
  });

  it('preserves stored boxes when creation is clicked before Writer state has loaded', async () => {
    await openPdf();
    const existing = createRichTextBoxElement({
      documentFingerprint: 'doc-1', pageIndex: 0,
      rect: { x: 10, y: 20, width: 180, height: 90 }, text: 'Saved before reopening',
    });
    const persistence = createMemoryWriterPersistence();
    await persistence.saveDocument(createWriterDocumentRecord('doc-1', [existing]));
    setWriterPersistenceAdapterForTests(persistence);
    expect(store().currentDocumentFingerprint).toBeNull();

    render(<WriterBoxControl />);
    fireEvent.click(button('New Writer Box'));

    await waitFor(() => expect(store().elements).toHaveLength(2));
    expect(store().elements[0]).toMatchObject({ id: existing.id, plainText: 'Saved before reopening' });
    expect(store().editingId).toBe(store().elements[1].id);
  });

  it('closes options when the PDF is closed', async () => {
    await openPdf();
    render(<WriterBoxControl />);
    fireEvent.click(button('Style & Fit'));
    act(() => useSessionStore.getState().clearDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
