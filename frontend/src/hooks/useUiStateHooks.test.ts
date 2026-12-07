import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDarkMode } from './useDarkMode';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';
import { useSessionStore } from '@/core/session/store';

describe('useDarkMode', () => {
  function mockSystem(dark = false) {
    const query = new window.EventTarget();
    Object.assign(query, { matches: dark, media: '(prefers-color-scheme: dark)' });
    vi.stubGlobal('matchMedia', vi.fn(() => query as unknown as MediaQueryList));
    return {
      query,
      change(next: boolean) {
        Object.assign(query, { matches: next });
        const event = new window.Event('change');
        Object.defineProperty(event, 'matches', { value: next });
        query.dispatchEvent(event);
      },
    };
  }

  function assertRoot(theme: 'dark' | 'light', choice: 'system' | 'dark' | 'light') {
    const root = document.documentElement;
    expect(root.classList.contains('dark')).toBe(theme === 'dark');
    expect(root.dataset).toMatchObject({ theme, themeChoice: choice });
    expect(root.style.colorScheme).toBe(theme);
  }

  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.classList.remove('dark');
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.themeChoice;
    document.documentElement.style.colorScheme = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('reads the legacy choice and synchronously shares rapid toggles across consumers', () => {
    mockSystem();
    window.localStorage.setItem('theme', 'dark');
    const first = renderHook(useDarkMode);
    const second = renderHook(useDarkMode);
    expect(first.result.current).toMatchObject({ themeChoice: 'dark', isDarkMode: true });
    assertRoot('dark', 'dark');
    act(() => {
      first.result.current.toggleDarkMode();
      assertRoot('light', 'light');
      second.result.current.toggleDarkMode();
      assertRoot('dark', 'dark');
      first.result.current.toggleDarkMode();
    });
    expect(first.result.current).toMatchObject({ themeChoice: 'light', isDarkMode: false });
    expect(second.result.current).toMatchObject({ themeChoice: 'light', isDarkMode: false });
    expect(window.localStorage.getItem('theme')).toBe('light');
  });

  it('does not write at startup, follows OS changes in System only, and clears explicit choice on reset', () => {
    const os = mockSystem(true);
    const { result } = renderHook(useDarkMode);
    expect(result.current.themeChoice).toBe('system');
    assertRoot('dark', 'system');
    expect(window.localStorage.getItem('theme')).toBeNull();
    act(() => os.change(false));
    assertRoot('light', 'system');
    act(() => result.current.setThemeChoice('light'));
    act(() => os.change(true));
    assertRoot('light', 'light');
    act(() => result.current.setThemeChoice('system'));
    assertRoot('dark', 'system');
    expect(window.localStorage.getItem('theme')).toBeNull();
  });

  it('observes cross-tab storage changes and ignores unrelated or session-scoped updates', () => {
    mockSystem(true);
    const { result } = renderHook(useDarkMode);
    const emit = (key: string | null, value: string | null, area: Storage = window.localStorage) =>
      act(() => window.dispatchEvent(new StorageEvent('storage', { key, newValue: value, storageArea: area })));
    emit('other', 'light');
    emit('theme', 'light', window.sessionStorage);
    assertRoot('dark', 'system');
    emit('theme', 'light');
    expect(result.current.themeChoice).toBe('light');
    assertRoot('light', 'light');
    emit(null, null);
    assertRoot('dark', 'system');
    emit('theme', 'invalid');
    assertRoot('dark', 'system');
  });

  it('retains a usable selection through storage errors, including consumer remount', () => {
    mockSystem(false);
    const unavailable = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('Blocked'); });
    const first = renderHook(useDarkMode);
    act(() => first.result.current.setThemeChoice('dark'));
    assertRoot('dark', 'dark');
    first.unmount();
    const second = renderHook(useDarkMode);
    expect(second.result.current.isDarkMode).toBe(true);
    unavailable.mockRestore();
    act(() => second.result.current.setThemeChoice('system'));
    assertRoot('light', 'system');
  });

  it('releases OS and storage listeners when the last consumer unmounts', () => {
    const os = mockSystem(false);
    const mediaRemove = vi.spyOn(os.query, 'removeEventListener');
    const storageRemove = vi.spyOn(window, 'removeEventListener');
    const first = renderHook(useDarkMode);
    const second = renderHook(useDarkMode);
    first.unmount();
    expect(mediaRemove).not.toHaveBeenCalled();
    second.unmount();
    expect(mediaRemove).toHaveBeenCalledWith('change', expect.any(Function));
    expect(storageRemove).toHaveBeenCalledWith('storage', expect.any(Function));
    os.change(true);
    assertRoot('light', 'system');
  });
});

describe('useUnsavedChangesGuard', () => {
  it('calls preventDefault on beforeunload only when session is dirty', () => {
    useSessionStore.setState({ isDirty: false });
    const { unmount } = renderHook(() => useUnsavedChangesGuard());

    const cleanEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);

    act(() => {
      useSessionStore.setState({ isDirty: true });
    });
    const dirtyEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);

    unmount();
    useSessionStore.setState({ isDirty: false });
  });
});
