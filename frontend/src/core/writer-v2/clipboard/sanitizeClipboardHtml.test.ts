import { describe, expect, it } from 'vitest';
import { sanitizeClipboardHtml } from './sanitizeClipboardHtml';

describe('sanitizeClipboardHtml', () => {
  it('removes scripts, event handlers, and javascript urls', () => {
    const result = sanitizeClipboardHtml(`
      <div onclick="alert(1)">
        <script>alert(1)</script>
        <a href="javascript:alert(1)">bad</a>
        <span style="font-weight: bold; background-image: url(javascript:bad)">safe</span>
      </div>
    `);

    expect(result).not.toContain('<script');
    expect(result).not.toContain('onclick');
    expect(result).not.toContain('javascript:');
    expect(result).toContain('font-weight: bold');
    expect(result).not.toContain('background-image');
  });

  it('keeps basic rich text structure', () => {
    const result = sanitizeClipboardHtml(`
      <p><strong>Hello</strong> <em>writer</em></p>
      <ul><li>One</li><li>Two</li></ul>
    `);

    expect(result).toContain('<strong>');
    expect(result).toContain('<em>');
    expect(result).toContain('<ul>');
    expect(result).toContain('<li>');
  });

  it('blocks data:text/html urls', () => {
    const result = sanitizeClipboardHtml(`
      <a href="data:text/html,<script>alert(1)</script>">bad</a>
    `);

    expect(result).not.toContain('data:text/html');
  });
});

it('materializes supported Word class rules without mounting the stylesheet', () => {
  const html = sanitizeClipboardHtml(`<style><!--
    .MsoHeading1 {color:black;font-variant:small-caps;text-decoration:none}
    p.MsoHeading1 {font-size:12pt}
    p.MsoNormal {margin: 0 8pt 12pt 6pt; line-height:150%; text-indent:9pt}
    @media screen {.MsoHeading1 {background-color:lime}}
    span.MsoMark {background-color:yellow}
  --></style>
    <p class="MsoHeading1">Scope</p>
    <p class="MsoNormal" style="margin-bottom:10pt"><span class="MsoMark">Reference</span></p>`);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const heading = doc.querySelector('h1')!;
  expect(heading.textContent).toBe('Scope');
  expect(heading.style.fontSize).toBe('12px');
  expect(heading.style.color).toBe('black');
  expect(heading.style.getPropertyValue('font-variant-caps')).toBe('small-caps');
  expect(heading.style.backgroundColor).toBe('');
  const para = doc.querySelector('p')!;
  expect(para.style.marginLeft).toBe('6px');
  expect(para.style.marginBottom).toBe('10px');
  expect(para.style.textIndent).toBe('9px');
  expect(para.style.lineHeight).toBe('1.5');
  expect(doc.querySelector('span')?.style.backgroundColor).toBe('yellow');
  expect(doc.querySelector('[class], style')).toBeNull();
});

it('admits bounded Word tracking and left tabs without inventing links or tab markers', () => {
  const html = sanitizeClipboardHtml(`
    <p style="tab-stops:left 24pt; text-indent:-12pt"><a name="_Toc1"><span style="letter-spacing:-1pt">1.2</span></a>
    <span style="mso-tab-count:1">&nbsp;</span><a href="#_Toc1">Bookmark reference</a>
    <a href="https://example.com">Real link</a><span data-writer-tab>Not a tab</span></p>
    <p style="tab-stops:right 2in"><span style="letter-spacing:500pt">Invalid spacing</span><span style="mso-tab-count:9">&nbsp;</span></p>`);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(doc.querySelector('p')?.style.getPropertyValue('--writer-tab-stops')).toBe('left none 24px');
  expect(doc.querySelector('span[style*="letter-spacing"]')?.getAttribute('style')).toContain('letter-spacing: -1px');
  expect(doc.querySelectorAll('[data-writer-tab]')).toHaveLength(1);
  expect(doc.querySelectorAll('a')).toHaveLength(1);
  expect(doc.querySelector('a')?.href).toBe('https://example.com/');
  expect(doc.querySelectorAll('p')[1].style.getPropertyValue('--writer-tab-stops')).toBe('right none 144px');
  expect(html).not.toContain('500pt');
});
