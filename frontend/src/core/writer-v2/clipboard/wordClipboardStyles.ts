// Resolve only local, simple class rules from Word's HTML clipboard. Never
// attach the sheet to the app DOM, expand @rules, or fetch linked styles.
export function inlineWordClassStyles(doc: Document): void {
  const sheets = Array.from(doc.querySelectorAll('style')).map(node => node.textContent ?? '').join('\n');
  if (!sheets || sheets.length > 128_000 || !/\bMso\w+/i.test(sheets)) return;
  const rules: { tag: string; className: string; css: string; specificity: number; order: number }[] = [];
  const css = sheets.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--|-->/g, '');
  // Strip complete nested rule bodies without interpreting them as top-level CSS.
  let depth = 0;
  let start = 0;
  let body = 0;
  for (const match of css.matchAll(/[{}]/g)) {
    const index = match.index;
    if (match[0] === '{') {
      if (depth++ === 0) body = index;
      continue;
    }
    if (depth === 0 || --depth !== 0) continue;
    const selectors = css.slice(start, body);
    const declarations = css.slice(body + 1, index);
    start = index + 1;
    if (/[{}]/.test(declarations)) continue;
    for (const selector of selectors.split(',')) {
      const match = /^(p|h[1-6]|span|div)?\.(Mso[\w-]+)$/i.exec(selector.trim());
      if (match) rules.push({ tag: match[1]?.toLowerCase() ?? '', className: match[2], css: declarations, specificity: match[1] ? 2 : 1, order: rules.length });
    }
  }
  const byClass = new Map<string, typeof rules>();
  for (const rule of rules) {
    const matches = byClass.get(rule.className) ?? [];
    matches.push(rule);
    byClass.set(rule.className, matches);
  }
  for (const element of doc.body.querySelectorAll('[class]')) {
    const matching = new Set([...element.classList].flatMap(name => byClass.get(name) ?? []));
    const styles = rulesForElement(matching, element.localName);
    if (styles) element.setAttribute('style', `${styles};${element.getAttribute('style') ?? ''}`);
  }
}

function rulesForElement(rules: Set<{ tag: string; css: string; specificity: number; order: number }>, tag: string): string {
  return [...rules].filter(rule => !rule.tag || rule.tag === tag).sort((a, b) => a.specificity - b.specificity || a.order - b.order).map(rule => rule.css).join(';');
}
