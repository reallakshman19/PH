import { useSyncExternalStore } from 'react';

export type ThemeChoice = 'system' | 'light' | 'dark';
type ThemeSnapshot = Readonly<{ themeChoice: ThemeChoice; isDarkMode: boolean }>;

const KEY = 'theme';
const QUERY = '(prefers-color-scheme: dark)';
const snapshots = {
  systemLight: { themeChoice: 'system', isDarkMode: false },
  systemDark: { themeChoice: 'system', isDarkMode: true },
  light: { themeChoice: 'light', isDarkMode: false },
  dark: { themeChoice: 'dark', isDarkMode: true },
} as const satisfies Record<string, ThemeSnapshot>;

const readChoice = (value: string | null): ThemeChoice =>
  value === 'dark' || value === 'light' ? value : 'system';

function readSavedChoice(): ThemeChoice {
  try { return readChoice(window.localStorage.getItem(KEY)); }
  catch { return 'system'; }
}

function systemQuery() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(QUERY) : undefined;
}

function resolve(choice: ThemeChoice, prefersDark: boolean): ThemeSnapshot {
  return choice === 'system' ? prefersDark ? snapshots.systemDark : snapshots.systemLight : snapshots[choice];
}

function apply({ themeChoice, isDarkMode }: ThemeSnapshot) {
  const root = document.documentElement;
  const resolved = isDarkMode ? 'dark' : 'light';
  root.classList.toggle('dark', isDarkMode);
  root.dataset.theme = resolved;
  root.dataset.themeChoice = themeChoice;
  root.style.colorScheme = resolved;
}

const listeners = new Set<() => void>();
let current: ThemeSnapshot = snapshots.systemLight;
let media: MediaQueryList | undefined;
let stop: (() => void) | undefined;
let memoryChoice: ThemeChoice | undefined;

function publish(next: ThemeSnapshot) {
  apply(next);
  if (current === next) return;
  current = next;
  listeners.forEach((listener) => listener());
}

function getSnapshot(): ThemeSnapshot {
  if (typeof window === 'undefined') return snapshots.systemLight;
  if (stop) return current;
  return resolve(memoryChoice ?? readSavedChoice(), systemQuery()?.matches === true);
}

function subscribe(listener: () => void) {
  if (typeof window === 'undefined') return () => {};
  if (!stop) {
    media = systemQuery();
    function onSystem(event: MediaQueryListEvent) {
      if (current.themeChoice === 'system') publish(resolve('system', event.matches));
    }
    function onStorage(event: StorageEvent) {
      if (event.key !== null && event.key !== KEY) return;
      // Session storage (even with the same key) does not own app theme.
      if (event.storageArea) {
        try { if (event.storageArea !== window.localStorage) return; }
        catch { return; }
      }
      memoryChoice = undefined;
      publish(resolve(readChoice(event.newValue), media?.matches === true));
    }
    const query = media;
    if (query?.addEventListener) query.addEventListener('change', onSystem);
    else query?.addListener?.(onSystem);
    window.addEventListener('storage', onStorage);
    stop = () => {
      if (query?.removeEventListener) query.removeEventListener('change', onSystem);
      else query?.removeListener?.(onSystem);
      window.removeEventListener('storage', onStorage);
      media = undefined;
      stop = undefined;
    };
    publish(resolve(memoryChoice ?? readSavedChoice(), query?.matches === true));
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) stop?.();
  };
}

function setThemeChoice(choice: ThemeChoice) {
  if (typeof window === 'undefined') return;
  try {
    if (choice === 'system') window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, choice);
    memoryChoice = undefined;
  } catch {
    // A blocked or full store must not make a working theme selection unusable.
    memoryChoice = choice;
  }
  publish(resolve(choice, (media ?? systemQuery())?.matches === true));
}

function toggleDarkMode() {
  setThemeChoice(getSnapshot().isDarkMode ? 'light' : 'dark');
}

const getServerSnapshot = () => snapshots.systemLight;

export function useDarkMode() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return { ...snapshot, toggleDarkMode, setThemeChoice };
}
