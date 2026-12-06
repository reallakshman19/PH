import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { NewBlankDocumentDialog } from '@/components/dialogs/NewBlankDocumentDialog';
import { resolveDialogPageSetup } from '@/core/writer-v2/blankWriterPageSetup';

describe('BlankDocumentCreateDialog', () => {
  it('renders default controls', () => {
    render(
      <NewBlankDocumentDialog
        initialMode="writer" busy={false} error={null} confirmation={null}
        onKeepEditing={() => undefined} onConfirm={() => undefined}
        onCancel={() => undefined}
        onCreate={() => undefined}
      />,
    );

    expect(screen.getByTestId('blank-document-create-dialog')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'New Blank Document' })).toBeTruthy();
    expect(screen.getByLabelText('Document name')).toHaveValue('Untitled document');
    expect(screen.getByLabelText('Page size')).toHaveValue('A4');
    expect(screen.getByLabelText('Initial pages')).toHaveValue(1);
  });

  it('creates document with selected settings', () => {
    const onCreate = vi.fn();

    render(
      <NewBlankDocumentDialog
        initialMode="writer" busy={false} error={null} confirmation={null}
        onKeepEditing={() => undefined} onConfirm={() => undefined}
        onCancel={() => undefined}
        onCreate={onCreate}
      />,
    );

    fireEvent.change(screen.getByLabelText('Document name'), {
      target: { value: 'DocSpace Plan' },
    });
    fireEvent.change(screen.getByLabelText('Page size'), {
      target: { value: 'Letter' },
    });
    fireEvent.change(screen.getByLabelText('Orientation'), {
      target: { value: 'landscape' },
    });
    fireEvent.change(screen.getByLabelText('Margins'), {
      target: { value: 'narrow' },
    });
    fireEvent.change(screen.getByLabelText('Initial pages'), {
      target: { value: '3' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Create Writer document' }));

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0][0].title).toBe('DocSpace Plan');
    expect(onCreate.mock.calls[0][0].pageCount).toBe(3);
    expect(onCreate.mock.calls[0][0].pageSetup.preset).toBe('Letter');
    expect(onCreate.mock.calls[0][0].pageSetup.width).toBe(792);
    expect(onCreate.mock.calls[0][0].pageSetup.height).toBe(612);
    expect(onCreate.mock.calls[0][0].pageSetup.marginLeft).toBe(36);
  });

  it('cancels when cancel button is clicked', () => {
    const onCancel = vi.fn();

    render(
      <NewBlankDocumentDialog
        initialMode="writer" busy={false} error={null} confirmation={null}
        onKeepEditing={() => undefined} onConfirm={() => undefined}
        onCancel={onCancel}
        onCreate={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('resolves custom page setup', () => {
    const setup = resolveDialogPageSetup({
      preset: 'Custom',
      orientation: 'portrait',
      marginPreset: 'custom',
      customWidth: 400,
      customHeight: 600,
      customMargin: 24,
    });

    expect(setup.preset).toBe('Custom');
    expect(setup.width).toBe(400);
    expect(setup.height).toBe(600);
    expect(setup.marginTop).toBe(24);
    expect(setup.marginRight).toBe(24);
    expect(setup.marginBottom).toBe(24);
    expect(setup.marginLeft).toBe(24);
  });
});
