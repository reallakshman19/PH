import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { OcrPageScopeControl } from '../workflow/OcrPageScopeControl';

describe('OcrPageScopeControl', () => {
  it('shows the exact current and selected page numbers and the full count', () => {
    render(
      <OcrPageScopeControl
        value="selected"
        currentPageIndex={2}
        selectedPageIndexes={[0, 2]}
        pageCount={6}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('radio', { name: /^Current\s*Page 3$/ })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: /^Selected\s*pages 1, 3$/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /^All\s*6 pages$/ })).not.toBeChecked();
  });

  it('disables Selected when there is no page selection', () => {
    render(
      <OcrPageScopeControl
        value="all"
        currentPageIndex={0}
        selectedPageIndexes={[]}
        pageCount={4}
        onChange={vi.fn()}
      />,
    );

    const selected = screen.getByRole('radio', { name: /selected/i }) as HTMLInputElement;
    expect(selected.disabled).toBe(true);
    expect(screen.getByText('No pages selected')).toBeTruthy();
  });

  it('emits page scope changes', () => {
    const onChange = vi.fn();

    render(
      <OcrPageScopeControl
        value="selected"
        currentPageIndex={1}
        selectedPageIndexes={[1]}
        pageCount={3}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('radio', { name: /all/i }));
    expect(onChange).toHaveBeenCalledWith('all');
  });
});
