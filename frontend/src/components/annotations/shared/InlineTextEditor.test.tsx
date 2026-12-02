import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { InlineTextEditor } from './InlineTextEditor';

describe('InlineTextEditor', () => {
  it('renders with initial value and applies typography', () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();

    render(
      <InlineTextEditor
        defaultValue="Test Note"
        style={{
          fontSize: 14,
          fontFamily: 'Helvetica',
          color: '#2563eb',
          textAlign: 'center',
          backgroundColor: 'transparent',
        }}
        bounds={{ width: 100, height: 30 }}
        scale={1}
        onCommit={onCommit}
        onCancel={onCancel}
      />,
    );

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.value).toBe('Test Note');
    expect(textarea.style.fontSize).toBe('14px');
    expect(textarea.style.color).toBe('rgb(37, 99, 235)');
    expect(textarea.style.textAlign).toBe('center');
    expect(textarea.style.overflow).toBe('hidden');
    expect(textarea.style.resize).toBe('none');
  });

  it('commits on Enter (without Shift) and cancels on Escape', () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();

    render(
      <InlineTextEditor
        defaultValue="Initial"
        style={{ fontSize: 12 }}
        bounds={{ width: 100, height: 30 }}
        scale={1}
        onCommit={onCommit}
        onCancel={onCancel}
      />,
    );

    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'Committed Text' } });

    // Enter commits
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(onCommit).toHaveBeenCalledWith('Committed Text');

    // Escape cancels
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('does not commit on Enter while IME composition is active', () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();

    render(
      <InlineTextEditor
        defaultValue=""
        style={{ fontSize: 12 }}
        bounds={{ width: 100, height: 30 }}
        scale={1}
        onCommit={onCommit}
        onCancel={onCancel}
      />,
    );

    const textarea = screen.getByRole('textbox');

    // Start composition
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(onCommit).not.toHaveBeenCalled();

    // End composition
    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('inserts CAD symbols and passes style updates when formatting is adjusted', () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();

    render(
      <InlineTextEditor
        defaultValue="Pipe "
        style={{ fontSize: 12, color: '#111827' }}
        bounds={{ width: 120, height: 30 }}
        scale={1}
        onCommit={onCommit}
        onCancel={onCancel}
      />,
    );

    // Open CAD symbols popover
    const symbolBtn = screen.getByTitle(/insert engineering symbol/i);
    fireEvent.click(symbolBtn);

    // Click Diameter symbol
    const diameterBtn = screen.getByTitle('Diameter');
    fireEvent.click(diameterBtn);

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.value).toBe('Pipe Ø');

    // Click Bold toggle in floating toolbar
    const boldBtn = screen.getByTitle('Bold');
    fireEvent.click(boldBtn);

    // Commit
    const commitBtn = screen.getByTitle(/commit/i);
    fireEvent.click(commitBtn);

    expect(onCommit).toHaveBeenCalledWith('Pipe Ø', expect.objectContaining({ fontWeight: 'bold' }));
  });

  it('previews portable families and applies a valid custom size on commit', () => {
    const onCommit = vi.fn();
    render(
      <InlineTextEditor defaultValue="A callout" style={{ fontSize: 13.5 }}
        bounds={{ width: 200, height: 60 }} scale={1} typography="standard"
        onCommit={onCommit} onCancel={vi.fn()} />,
    );
    expect(screen.getByLabelText('Font Size')).toHaveValue('13.5');
    fireEvent.change(screen.getByLabelText('Font Family'), { target: { value: 'mono' } });
    const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(editor.style.fontFamily).toContain('Courier New');
    fireEvent.change(screen.getByLabelText('Font Size'), { target: { value: 'custom' } });
    const size = screen.getByLabelText('Custom font size in points');
    fireEvent.change(size, { target: { value: '145' } });
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    fireEvent.change(size, { target: { value: '17.25' } });
    fireEvent.keyDown(size, { key: 'Enter' });
    expect(editor.style.fontSize).toBe('17.25px');
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTitle('Commit (Enter)'));
    expect(onCommit).toHaveBeenCalledWith('A callout', {
      fontFamily: 'Courier New, Courier, monospace', fontSize: 17.25,
    });
  });

  it('preserves imported typography without disabling the text editor', () => {
    const onCommit = vi.fn();
    render(
      <InlineTextEditor defaultValue="Original" style={{ fontSize: 14 }}
        bounds={{ width: 200, height: 60 }} scale={1} typography="protected"
        onCommit={onCommit} onCancel={vi.fn()} />,
    );
    expect(screen.queryByLabelText('Font Family')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Font Size')).not.toBeInTheDocument();
    expect(screen.getByText('14 pt · original')).toBeVisible();
    expect(screen.getByTitle('Bold')).toBeDisabled();
    const editor = screen.getByRole('textbox');
    fireEvent.change(editor, { target: { value: 'Edited' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('Edited');
  });

  it('normalizes carriage returns (\\r) from native PDF callouts and avoids scrollbars', () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();

    render(
      <InlineTextEditor
        defaultValue={'Rest\rAxial Stop- Normal'}
        style={{ fontSize: 10, color: '#FF0000' }}
        bounds={{ width: 110, height: 26, y: 30 }}
        scale={1}
        onCommit={onCommit}
        onCancel={onCancel}
      />,
    );

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    // Normalized to standard \n newline
    expect(textarea.value).toBe('Rest\nAxial Stop- Normal');
    expect(textarea.className).toContain('inline-text-editor-textarea');

    // Bounds.y < 48 places toolbar below
    const toolbar = screen.getByTestId('floating-format-toolbar');
    expect(toolbar.className).toContain('top-full');

    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('Rest\nAxial Stop- Normal');
  });
});
