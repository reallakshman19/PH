import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { BatchRunDialog } from './BatchRunDialog';

vi.mock('@/components/ui/Modal', () => ({
  Modal: ({
    isOpen,
    title,
    children,
  }: {
    isOpen: boolean;
    title: string;
    children: React.ReactNode;
  }) => isOpen ? (
    <div>
      <h2>{title}</h2>
      {children}
    </div>
  ) : null,
}));

describe('BatchRunDialog', () => {
  it('exposes canonical workflows with explicit selection and donor configuration', () => {
    render(
      <BatchRunDialog
        isOpen
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByText('Diagonal DRAFT Watermark')).toBeInTheDocument();
    expect(screen.getByText('Review Stamp — Current Page')).toBeInTheDocument();

    expect(screen.getByText('Rotate Selected Pages 90°')).toBeInTheDocument();
    expect(screen.getByText('Extract Selected Pages')).toBeInTheDocument();
    expect(screen.getByText('Split Selected Pages')).toBeInTheDocument();
    expect(screen.getByText('Remove Selected Pages')).toBeInTheDocument();
    expect(screen.getByText('Merge Two Donor Files')).toBeInTheDocument();
    expect(screen.getByText('Replace First Page from Donor')).toBeInTheDocument();
  });

  it('returns the selected canonical recipe', () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();

    render(
      <BatchRunDialog
        isOpen
        onClose={onClose}
        onConfirm={onConfirm}
      />,
    );

    fireEvent.change(screen.getByLabelText('Batch workflow'), {
      target: { value: 'diagonal-watermark-draft' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Choose PDFs & Run' }),
    );

    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'diagonal-watermark-draft',
        name: 'Diagonal DRAFT Watermark',
      }),{},false,
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('blocks confirmation while another Automate workflow is active', () => {
    render(
      <BatchRunDialog
        isOpen
        disabled
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByLabelText('Batch workflow')).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Choose PDFs & Run' }),
    ).toBeDisabled();
  });
});
