// @vitest-environment node
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useDarkMode } from './useDarkMode';

describe('theme on the server', () => {
  it('renders without reading a browser or starting listeners', () => {
    function ThemeProbe() {
      const { themeChoice, isDarkMode } = useDarkMode();
      return createElement('span', null, themeChoice + '/' + (isDarkMode ? 'dark' : 'light'));
    }
    expect(typeof window).toBe('undefined');
    expect(renderToString(createElement(ThemeProbe))).toBe('<span>system/light</span>');
  });
});
