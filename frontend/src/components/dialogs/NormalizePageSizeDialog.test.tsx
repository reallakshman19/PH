import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { NormalizePageSizeDialog } from './NormalizePageSizeDialog';

describe('NormalizePageSizeDialog', () => {
  it('defaults to A4 and keeps the original drawing scale', () => {
    render(
      <NormalizePageSizeDialog
        isOpen={true}
        totalDocumentPages={5}
        selectedPages={[]}
        currentPage={1}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByRole('dialog', { name: 'Resize pages' })).toBeInTheDocument();
    expect(screen.getByTestId('preset-A4')).toHaveClass('border-blue-600');
    expect(screen.getByTestId('strategy-center')).toHaveClass('border-blue-600');
    expect(screen.getByRole('button', { name: 'Apply resize' })).toBeEnabled();
  });

  it('submits original-scale A4 for the current page and closes after success', async () => {
    const handleConfirm = vi.fn();
    const handleClose = vi.fn();

    render(
      <NormalizePageSizeDialog
        isOpen={true}
        totalDocumentPages={5}
        selectedPages={[]}
        currentPage={1}
        onClose={handleClose}
        onConfirm={handleConfirm}
      />,
    );

    fireEvent.click(screen.getByTestId('normalize-submit-button'));

    expect(handleConfirm).toHaveBeenCalledWith({
      preset: 'A4',
      strategy: 'center',
      orientation: 'preserve',
      pageIndices: [0],
      customDimensions: undefined,
    });
    await waitFor(() => expect(handleClose).toHaveBeenCalledTimes(1));
  });

  it('allows selecting Letter preset, center strategy, and custom page range', () => {
    const handleConfirm = vi.fn();

    render(
      <NormalizePageSizeDialog
        isOpen={true}
        totalDocumentPages={6}
        selectedPages={[]}
        currentPage={1}
        onClose={vi.fn()}
        onConfirm={handleConfirm}
      />,
    );

    fireEvent.click(screen.getByTestId('preset-Letter'));
    fireEvent.click(screen.getByTestId('strategy-center'));
    fireEvent.click(screen.getByLabelText('Custom range'));

    const rangeInput = screen.getByTestId('normalize-range-input');
    fireEvent.change(rangeInput, { target: { value: '2-4' } });

    fireEvent.click(screen.getByTestId('normalize-submit-button'));

    expect(handleConfirm).toHaveBeenCalledWith({
      preset: 'Letter',
      strategy: 'center',
      orientation: 'preserve',
      pageIndices: [1, 2, 3],
      customDimensions: undefined,
    });
  });

  it('supports custom dimensions and validates positive numbers', () => {
    const handleConfirm = vi.fn();

    render(
      <NormalizePageSizeDialog
        isOpen={true}
        totalDocumentPages={3}
        selectedPages={[]}
        currentPage={1}
        onClose={vi.fn()}
        onConfirm={handleConfirm}
      />,
    );

    fireEvent.click(screen.getByTestId('preset-Custom'));
    const widthInput = screen.getByTestId('custom-width-input');
    const heightInput = screen.getByTestId('custom-height-input');

    fireEvent.change(widthInput, { target: { value: '500' } });
    fireEvent.change(heightInput, { target: { value: '700' } });

    fireEvent.click(screen.getByTestId('normalize-submit-button'));

    expect(handleConfirm).toHaveBeenCalledWith({
      preset: 'Custom',
      strategy: 'center',
      orientation: 'preserve',
      pageIndices: [0],
      customDimensions: { width: 500, height: 700 },
    });
  });

  it('disables submit on invalid custom dimensions', () => {
    render(
      <NormalizePageSizeDialog
        isOpen={true}
        totalDocumentPages={3}
        selectedPages={[]}
        currentPage={1}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('preset-Custom'));
    const widthInput = screen.getByTestId('custom-width-input');
    fireEvent.change(widthInput, { target: { value: '-50' } });

    expect(screen.getByTestId('normalize-submit-button')).toBeDisabled();
  });
});
