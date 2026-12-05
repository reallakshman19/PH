import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PS_ISONOTE_ADMISSION_LIMITS } from '@/core/macro/psIsonote/psIsonoteAdmission';
import { PsIsonoteRecipeBuilder } from './PsIsonoteRecipeBuilder';

afterEach(() => {
  cleanup();
});

describe('PsIsonoteRecipeBuilder admission', () => {
  it('rejects an oversized uploaded file without ever calling File.text()', async () => {
    const { container } = render(<PsIsonoteRecipeBuilder />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toBeTruthy();

    let textCalled = false;
    const oversizedFile = new File(['ignored'], 'huge.csv', { type: 'text/csv' });
    Object.defineProperty(oversizedFile, 'size', {
      value: PS_ISONOTE_ADMISSION_LIMITS.maxUploadedSourceBytes + 1,
    });
    oversizedFile.text = async () => {
      textCalled = true;
      return 'x'.repeat(1000);
    };

    await fireEvent.change(input, { target: { files: [oversizedFile] } });

    expect(textCalled).toBe(false);
    expect(await screen.findByText(/PS\/ISONOTE admission rejected/i)).toBeTruthy();
  });

  it('rejects pasted/typed text past the code-unit limit without updating the textarea value', () => {
    render(<PsIsonoteRecipeBuilder />);
    const textarea = screen.getByLabelText('Find / Label / Callout table') as HTMLTextAreaElement;

    const huge = 'x'.repeat(PS_ISONOTE_ADMISSION_LIMITS.maxPastedSourceCodeUnits + 1);
    fireEvent.change(textarea, { target: { value: huge } });

    expect(textarea.value).toBe('');
    expect(screen.getByText(/PS\/ISONOTE admission rejected/i)).toBeTruthy();
  });

  it('does not expose Evidence ZIP export before an audit report exists', () => {
    render(<PsIsonoteRecipeBuilder />);
    expect(screen.queryByRole('button', { name: /Evidence ZIP/i })).toBeNull();
  });

  it('exposes text box color, transparent background, box border color, and font color controls', () => {
    render(<PsIsonoteRecipeBuilder />);

    const boxColorInput = screen.getByLabelText('Text box color') as HTMLInputElement;
    const fontColorInput = screen.getByLabelText('Font color') as HTMLInputElement;
    const borderColorInput = screen.getByLabelText('Box border color') as HTMLInputElement;
    const transparentCheckbox = screen.getByLabelText('Transparent background') as HTMLInputElement;
    const autoBorderCheckbox = screen.getByLabelText('Auto border') as HTMLInputElement;

    expect(boxColorInput.value).toBe('#ffffff');
    expect(boxColorInput.disabled).toBe(false);
    expect(fontColorInput.value).toBe('#0f172a');
    expect(transparentCheckbox.checked).toBe(false);
    expect(autoBorderCheckbox.checked).toBe(true);

    fireEvent.change(boxColorInput, { target: { value: '#fef3c7' } });
    expect(boxColorInput.value).toBe('#fef3c7');

    fireEvent.click(transparentCheckbox);
    expect(transparentCheckbox.checked).toBe(true);
    expect(boxColorInput.disabled).toBe(true);

    fireEvent.change(fontColorInput, { target: { value: '#1d4ed8' } });
    expect(fontColorInput.value).toBe('#1d4ed8');
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(fontColorInput.value).toBe('#0f172a');

    fireEvent.change(borderColorInput, { target: { value: '#b91c1c' } });
    expect(autoBorderCheckbox.checked).toBe(false);
    expect(borderColorInput.value).toBe('#b91c1c');

    fireEvent.click(autoBorderCheckbox);
    expect(autoBorderCheckbox.checked).toBe(true);
  });
});
