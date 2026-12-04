import {
  describe,
  expect,
  it,
} from 'vitest';
import {
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import {
  createOcrExecutionPolicy,
  type OcrExecutionPolicy,
} from '@/core/ocr/ocrExecutionPolicy';
import { OcrExecutionSettingsPanel } from '../OcrExecutionSettingsPanel';

describe('OcrExecutionSettingsPanel', () => {
  it('renders execution settings', () => {
    render(
      <OcrExecutionSettingsPanel
        policy={createOcrExecutionPolicy()}
        estimatedMemoryBytes={10 * 1024 * 1024}
        onChange={() => undefined}
      />,
    );

    expect(screen.getByTestId('ocr-execution-settings-panel')).toBeTruthy();
    expect(screen.getByText('Image and text processing')).toBeTruthy();
    expect(screen.getByTestId('ocr-execution-memory').textContent).toContain('10 MB');
  });

  it('updates preset', () => {
    let policy: OcrExecutionPolicy = createOcrExecutionPolicy();

    render(
      <OcrExecutionSettingsPanel
        policy={policy}
        onChange={(next) => {
          policy = next;
        }}
      />,
    );

    fireEvent.change(screen.getByTestId('ocr-execution-preset'), {
      target: {
        value: 'fast',
      },
    });

    expect(policy.preset).toBe('fast');
    expect(policy.rasterScale).toBe(1.5);
  });

  it('updates preprocessing mode', () => {
    let policy: OcrExecutionPolicy = createOcrExecutionPolicy();

    render(
      <OcrExecutionSettingsPanel
        policy={policy}
        onChange={(next) => {
          policy = next;
        }}
      />,
    );

    fireEvent.change(screen.getByTestId('ocr-execution-preprocessing'), {
      target: {
        value: 'sauvola',
      },
    });

    expect(policy.preprocessing).toEqual({ mode: 'sauvola' });

    fireEvent.change(screen.getByTestId('ocr-execution-preprocessing'), {
      target: {
        value: 'unsharp-sauvola',
      },
    });

    expect(policy.preprocessing).toEqual({ mode: 'unsharp-sauvola' });
  });

  it('updates numeric policy fields', () => {
    let policy: OcrExecutionPolicy = createOcrExecutionPolicy();

    render(
      <OcrExecutionSettingsPanel
        policy={policy}
        onChange={(next) => {
          policy = next;
        }}
      />,
    );

    fireEvent.change(screen.getByTestId('ocr-execution-scale'), {
      target: {
        value: '3',
      },
    });

    expect(policy.rasterScale).toBe(3);

    fireEvent.click(screen.getByText('Render limits and timeouts'));
    const timeout = screen.getByTestId('ocr-execution-timeout');
    fireEvent.change(timeout, { target: { value: '1801' } });
    expect(timeout).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a whole number from 5 to 1800.');
    expect(policy.timeoutMs).toBe(90_000);
    fireEvent.change(timeout, {
      target: {
        value: '45',
      },
    });

    expect(policy.timeoutMs).toBe(45_000);
    expect(timeout).not.toHaveAttribute('aria-invalid');
    fireEvent.change(screen.getByTestId('ocr-execution-timeout-per-page'), { target: { value: '0' } });
    expect(policy.timeoutPerAdditionalPageMs).toBe(0);
  });

  it('omits page-count truncation and allow-large override controls', () => {
    const policy: OcrExecutionPolicy = createOcrExecutionPolicy();

    render(
      <OcrExecutionSettingsPanel
        policy={policy}
        onChange={() => undefined}
      />,
    );

    expect(screen.queryByTestId('ocr-execution-max-pages')).toBeNull();
    expect(screen.queryByTestId('ocr-execution-allow-large')).toBeNull();
  });

  it('shows cancel button while running', () => {
    let cancelled = false;

    render(
      <OcrExecutionSettingsPanel
        policy={createOcrExecutionPolicy()}
        running
        onChange={() => undefined}
        onCancel={() => {
          cancelled = true;
        }}
      />,
    );

    fireEvent.click(screen.getByTestId('ocr-execution-cancel'));

    expect(cancelled).toBe(true);
  });

  it('updates domain lexicon and fallback settings', () => {
    let policy: OcrExecutionPolicy = createOcrExecutionPolicy();

    render(
      <OcrExecutionSettingsPanel
        policy={policy}
        onChange={(next) => {
          policy = next;
        }}
      />,
    );

    fireEvent.change(screen.getByTestId('ocr-execution-domain-lexicon'), {
      target: {
        value: 'none',
      },
    });
    expect(policy.domainLexicon).toBe('none');

    fireEvent.click(screen.getByTestId('ocr-execution-multi-pass'));
    expect(policy.multiPass).toBe(false);

    fireEvent.click(screen.getByTestId('ocr-execution-preserve-spaces'));
    expect(policy.preserveInterwordSpaces).toBe(false);
  });

  it('applies fast and 10-page batch policies from the same preset selector', () => {
    let policy: OcrExecutionPolicy = createOcrExecutionPolicy();

    render(
      <OcrExecutionSettingsPanel
        policy={policy}
        onChange={(next) => {
          policy = next;
        }}
      />,
    );

    fireEvent.change(screen.getByTestId('ocr-execution-preset'), { target: { value: 'ten-page-batch' } });
    expect(policy.preset).toBe('ten-page-batch');
    expect(policy.rasterScale).toBe(3);
    expect(policy.batchChunkSize).toBe(10);

    fireEvent.change(screen.getByTestId('ocr-execution-preset'), { target: { value: 'fast' } });
    expect(policy.preset).toBe('fast');
    expect(policy.rasterScale).toBe(1.5);
  });
});
