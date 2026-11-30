import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NewBlankDocumentDialog } from '@/components/dialogs/NewBlankDocumentDialog';

describe('BlankDocumentCreateDialog — Templates', () => {
  it('renders template selector with Blank Canvas as default', () => {
    render(
      <NewBlankDocumentDialog
        initialMode="writer" busy={false} error={null} confirmation={null}
        onKeepEditing={() => undefined} onConfirm={() => undefined}
        onCancel={() => undefined}
        onCreate={() => undefined}
      />,
    );

    const templateSelect = screen.getByLabelText('Page template');
    expect(templateSelect).toBeInTheDocument();
    expect(templateSelect).toHaveValue('blank');
    expect(screen.queryByLabelText('Template spacing (pt)')).toBeNull();
  });

  it('reveals spacing input when ruled notebook is selected', () => {
    render(
      <NewBlankDocumentDialog
        initialMode="writer" busy={false} error={null} confirmation={null}
        onKeepEditing={() => undefined} onConfirm={() => undefined}
        onCancel={() => undefined}
        onCreate={() => undefined}
      />,
    );

    fireEvent.change(screen.getByLabelText('Page template'), {
      target: { value: 'ruled' },
    });

    const spacingInput = screen.getByLabelText('Template spacing (pt)');
    expect(spacingInput).toBeInTheDocument();
    expect(spacingInput).toHaveValue(24);

    expect(screen.getByRole('complementary')).toHaveTextContent('Ruled Notebook');
  });

  it('submits selected template and custom spacing in onCreate payload', () => {
    const onCreate = vi.fn();

    render(
      <NewBlankDocumentDialog
        initialMode="writer" busy={false} error={null} confirmation={null}
        onKeepEditing={() => undefined} onConfirm={() => undefined}
        onCancel={() => undefined}
        onCreate={onCreate}
      />,
    );

    fireEvent.change(screen.getByLabelText('Page template'), {
      target: { value: 'grid' },
    });

    const spacingInput = screen.getByLabelText('Template spacing (pt)');
    fireEvent.change(spacingInput, {
      target: { value: '30' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Create Writer document' }));

    expect(onCreate).toHaveBeenCalledTimes(1);
    const { pageSetup } = onCreate.mock.calls[0][0];
    expect(pageSetup.pageTemplate).toBeDefined();
    expect(pageSetup.pageTemplate?.kind).toBe('grid');
    expect(pageSetup.pageTemplate?.spacing).toBe(30);
  });

  it('supports selecting Cornell Notes and Music Manuscript templates', () => {
    const onCreate = vi.fn();

    render(
      <NewBlankDocumentDialog
        initialMode="writer" busy={false} error={null} confirmation={null}
        onKeepEditing={() => undefined} onConfirm={() => undefined}
        onCancel={() => undefined}
        onCreate={onCreate}
      />,
    );

    fireEvent.change(screen.getByLabelText('Page template'), {
      target: { value: 'cornell' },
    });
    expect(screen.getByRole('complementary')).toHaveTextContent('Cornell Notes');

    fireEvent.change(screen.getByLabelText('Page template'), {
      target: { value: 'music-staff' },
    });
    expect(screen.getByRole('complementary')).toHaveTextContent('Music Manuscript');

    fireEvent.click(screen.getByRole('button', { name: 'Create Writer document' }));

    expect(onCreate).toHaveBeenCalledTimes(1);
    const { pageSetup } = onCreate.mock.calls[0][0];
    expect(pageSetup.pageTemplate?.kind).toBe('music-staff');
    expect(pageSetup.pageTemplate?.spacing).toBe(7);
  });
});
