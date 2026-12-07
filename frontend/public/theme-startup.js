/* Apply the persisted theme before the app's stylesheet or first paint. */
(() => {
  let choice = 'system';
  try {
    const stored = window.localStorage.getItem('theme');
    if (stored === 'dark' || stored === 'light') choice = stored;
  } catch {
    // Storage may be unavailable; use the system preference.
  }
  const dark = choice === 'dark' || (choice === 'system' &&
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const root = document.documentElement;
  const resolved = dark ? 'dark' : 'light';
  root.classList.toggle('dark', dark);
  root.dataset.theme = resolved;
  root.dataset.themeChoice = choice;
  root.style.colorScheme = resolved;
})();
