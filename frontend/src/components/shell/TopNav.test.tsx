import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TopNav } from './TopNav';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useCapabilities } from '@/hooks/useCapabilities';
import { useEditorStore } from '@/core/editor/store';
import { useSearchStore } from '@/core/search/store';

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(),
}));

vi.mock('@/hooks/useCapabilities', () => ({
  useCapabilities: vi.fn(),
}));

describe('TopNav — mobile variant', () => {
  beforeEach(() => {
    vi.mocked(useIsMobile).mockReturnValue(true);
    vi.mocked(useCapabilities).mockReturnValue({
      mode: 'preview',
      serverAlive: false,
      canUseClientPdfTools: true,
      canUseClientAnnotations: true,
      canUseClientWriter: true,
      canUseClientMacros: true,
      canUseServerOcr: false,
      canUseServerAnnotations: false,
      canUseMacroApi: false,
      canProbeServer: false,
      hasServerOcr: false,
      hasPreviewOcr: false,
      hasMacroConsole: false,
      hasServerAnnotations: false,
      latencyMs: null,
    });
  });

  it('renders mobile hamburger button with touch-target class (H3-T2)', () => {
    render(<TopNav />);
    const hamburger = screen.getByTestId('mobile-hamburger');
    expect(hamburger).toBeInTheDocument();
    // min-h-[44px] and min-w-[44px] ensure the 44×44px WCAG touch target
    expect(hamburger.className).toContain('min-h-[44px]');
    expect(hamburger.className).toContain('min-w-[44px]');
  });

  it('does not render desktop search bar in mobile variant', () => {
    render(<TopNav />);
    // Desktop search placeholder text should not appear in the mobile layout
    expect(screen.queryByPlaceholderText(/search or run a command/i)).not.toBeInTheDocument();
  });

  it('opens touch Settings without desktop panel resize controls', () => {
    render(<TopNav />);
    expect(screen.queryByTestId('theme-toggle')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Settings$/ }));
    expect(screen.getByRole('dialog', { name: /^Settings$/ })).toBeVisible();
    expect(screen.getByRole('radio', { name: /^System$/ })).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: /^Show sidebar$/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Close settings$/ }));
    expect(screen.queryByRole('dialog', { name: /^Settings$/ })).not.toBeInTheDocument();
  });
});

describe('TopNav — desktop variant', () => {
  beforeEach(() => {
    vi.mocked(useIsMobile).mockReturnValue(false);
    useEditorStore.setState({
      activeMode: 'view',
      sidebarTab: 'thumbnails',
      leftPanelWidth: 0,
    });
    vi.mocked(useCapabilities).mockReturnValue({
      mode: 'preview',
      serverAlive: false,
      canUseClientPdfTools: true,
      canUseClientAnnotations: true,
      canUseClientWriter: true,
      canUseClientMacros: true,
      canUseServerOcr: false,
      canUseServerAnnotations: false,
      canUseMacroApi: false,
      canProbeServer: false,
      hasServerOcr: false,
      hasPreviewOcr: false,
      hasMacroConsole: true,
      hasServerAnnotations: false,
      latencyMs: null,
    });
  });

  it('opens the unified Automate sidebar at its last width from the desktop mode tab', () => {
    useEditorStore.getState().setLeftPanelWidth(23);
    useEditorStore.getState().setLeftPanelVisible(false);
    render(<TopNav />);

    fireEvent.click(screen.getByRole('tab', { name: /Automate/i }));

    expect(useEditorStore.getState().activeMode).toBe('generate');
    expect(useEditorStore.getState().sidebarTab).toBe('macros');
    expect(useEditorStore.getState().leftPanelWidth).toBe(23);
  });

  it('renders unified desktop single-row header layout', () => {
    render(<TopNav />);
    // Check that modes tabs are rendered
    expect(screen.getByRole('tab', { name: /File/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /View/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Annotate/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Draw/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Write/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Organize/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Automate/i })).toBeInTheDocument();

    // Check that search pill and actions are rendered
    expect(screen.getByPlaceholderText(/find in document/i)).toBeInTheDocument();
    expect(screen.getByTestId('theme-toggle')).toBeInTheDocument();
  });

  it('renders search match count badge and cycles next/prev on Enter / Shift+Enter', () => {
    useSearchStore.setState({
      query: 'valve',
      hits: [
        { id: 'hit-1', pageNumber: 1, snippet: 'valve 1', rects: [] },
        { id: 'hit-2', pageNumber: 2, snippet: 'valve 2', rects: [] },
      ],
      activeHitId: 'hit-1',
      isOverlayVisible: true,
    });

    render(<TopNav />);

    const badge = screen.getByTestId('topnav-search-match-badge');
    expect(badge).toHaveTextContent('1/2');

    const input = screen.getByPlaceholderText(/find in document/i);

    // Enter cycles to next hit
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useSearchStore.getState().activeHitId).toBe('hit-2');
    expect(screen.getByTestId('topnav-search-match-badge')).toHaveTextContent('2/2');

    // Shift+Enter cycles to prev hit
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(useSearchStore.getState().activeHitId).toBe('hit-1');
    expect(screen.getByTestId('topnav-search-match-badge')).toHaveTextContent('1/2');
  });
  it('keeps the PDF width while typing and opens the pane only on request', () => {
    useSearchStore.getState().resetDocumentSearch();
    render(<TopNav />);
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    const input = screen.getByRole('searchbox', { name: 'Find in document' });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'PS-111042.5' } });
    expect(useSearchStore.getState().query).toBe('PS-111042.5');
    expect(useEditorStore.getState().sidebarTab).toBe('thumbnails');
    expect(useEditorStore.getState().leftPanelWidth).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Show search results' }));
    expect(useEditorStore.getState().sidebarTab).toBe('search');
    expect(useEditorStore.getState().leftPanelWidth).toBeGreaterThan(0);
  });

});
